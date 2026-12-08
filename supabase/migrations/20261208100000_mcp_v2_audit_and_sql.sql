-- MCP connector v2: audit log + SQL helpers used by /api/mcp.
-- Adds new objects only; no existing table or row is modified.

-- 1. Audit log: who did what through the AI connector (reads of sensitive data, previews, commits, n8n triggers).
create table if not exists public.mcp_audit_log (
    id              bigserial primary key,
    created_at      timestamptz not null default now(),
    actor_email     text not null,
    actor_name      text,
    actor_label     text,              -- e.g. "Sumeth (via AI · Claude)" — what we stamp into *_by columns
    client          text,              -- Claude / ChatGPT / unknown
    tool            text not null,
    action          text not null,     -- sensitive_read | preview | commit | write | n8n
    target_table    text,
    params          jsonb,             -- the exact operation (re-used by commit_write)
    affected_rows   integer,
    before_data     jsonb,
    after_data      jsonb,
    status          text not null default 'ok',  -- ok | preview | committed | expired | failed
    error           text,
    preview_expires_at timestamptz,
    committed_at    timestamptz
);

create index if not exists mcp_audit_log_created_idx on public.mcp_audit_log (created_at desc);
create index if not exists mcp_audit_log_actor_idx on public.mcp_audit_log (actor_email, created_at desc);

alter table public.mcp_audit_log enable row level security;  -- no policies: service role only
revoke all on public.mcp_audit_log from anon, authenticated;

-- 2. Read-only SQL. Wraps the query in a sub-select (blocks DML / multiple statements) and switches the
--    transaction to read-only so nothing can write, not even a function the query calls.
--    Pages with offset/limit; fetches limit+1 to report has_more without a second scan.
create or replace function public.mcp_read_sql(p_sql text, p_offset integer default 0, p_limit integer default 500)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
    v_rows jsonb;
    v_n    integer;
    v_sql  text := regexp_replace(p_sql, ';\s*$', '');
begin
    perform set_config('transaction_read_only', 'on', true);

    execute format(
        'select coalesce(jsonb_agg(to_jsonb(q)), ''[]''::jsonb), count(*) from (select * from (%s) _mcp offset %s limit %s) q',
        v_sql, greatest(p_offset, 0), greatest(p_limit, 1) + 1
    ) into v_rows, v_n;

    if v_n > p_limit then
        v_rows := v_rows - p_limit;  -- drop the probe row
    end if;

    return jsonb_build_object('rows', v_rows, 'has_more', v_n > p_limit);
end;
$$;

-- 3. Structured write with preview. p_commit=false runs the change, captures before/after, then rolls back.
--    p_commit=true runs it for real; when p_expected is given and the row count differs, it aborts
--    (someone changed the data since the preview).
create or replace function public.mcp_write(
    p_table    text,
    p_op       text,               -- update | insert | delete
    p_where    text default null,  -- SQL boolean expression for update/delete (columns unqualified)
    p_set      jsonb default null, -- {column: value} for update
    p_rows     jsonb default null, -- [{column: value}, ...] for insert
    p_commit   boolean default false,
    p_expected integer default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
    v_before jsonb := '[]'::jsonb;
    v_after  jsonb := '[]'::jsonb;
    v_count  integer := 0;
    v_cols   text;
    v_sets   text;
begin
    if p_table is null or not exists (
        select 1 from information_schema.tables where table_schema = 'public' and table_name = p_table and table_type = 'BASE TABLE'
    ) then
        raise exception 'Unknown table: %', p_table;
    end if;
    if p_table = 'mcp_audit_log' then
        raise exception 'mcp_audit_log cannot be modified through the connector';
    end if;
    if p_op in ('update', 'delete') and (p_where is null or btrim(p_where) = '') then
        raise exception 'A WHERE condition is required for %', p_op;
    end if;
    if p_where is not null and position(';' in p_where) > 0 then
        raise exception 'WHERE condition must not contain ";"';
    end if;

    begin
        if p_op = 'update' then
            if p_set is null or jsonb_typeof(p_set) <> 'object' or p_set = '{}'::jsonb then
                raise exception 'p_set must be a non-empty object';
            end if;
            select string_agg(format('%1$I = (select %1$I from jsonb_populate_record(null::public.%2$I, $1))', k, p_table), ', ')
              into v_sets from jsonb_object_keys(p_set) k;

            execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from public.%I t where %s', p_table, p_where)
               into v_before;
            execute format(
                'with w as (update public.%I t set %s where %s returning t.*) select coalesce(jsonb_agg(to_jsonb(w)), ''[]''::jsonb), count(*) from w',
                p_table, v_sets, p_where
            ) using p_set into v_after, v_count;

        elsif p_op = 'delete' then
            execute format(
                'with w as (delete from public.%I t where %s returning t.*) select coalesce(jsonb_agg(to_jsonb(w)), ''[]''::jsonb), count(*) from w',
                p_table, p_where
            ) into v_before, v_count;

        elsif p_op = 'insert' then
            if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
                raise exception 'p_rows must be a non-empty array';
            end if;
            select string_agg(distinct format('%I', k), ', ')
              into v_cols from jsonb_array_elements(p_rows) r, jsonb_object_keys(r) k;
            execute format(
                'with w as (insert into public.%1$I (%2$s) select %2$s from jsonb_populate_recordset(null::public.%1$I, $1) returning *) select coalesce(jsonb_agg(to_jsonb(w)), ''[]''::jsonb), count(*) from w',
                p_table, v_cols
            ) using p_rows into v_after, v_count;

        else
            raise exception 'Unknown op: % (use update | insert | delete)', p_op;
        end if;

        if p_commit and p_expected is not null and v_count <> p_expected then
            raise exception using errcode = 'MCP02',
                message = format('Conflict: preview affected %s rows but now %s — data changed since the preview, run a new preview', p_expected, v_count);
        end if;

        if not p_commit then
            raise exception using errcode = 'MCP01', message = 'preview rollback';
        end if;
    exception when sqlstate 'MCP01' then
        null;  -- preview: changes rolled back, captured values kept (plpgsql variables are not transactional)
    end;

    return jsonb_build_object('committed', p_commit, 'affected_rows', v_count, 'before', v_before, 'after', v_after);
end;
$$;

revoke all on function public.mcp_read_sql(text, integer, integer) from public, anon, authenticated;
revoke all on function public.mcp_write(text, text, text, jsonb, jsonb, boolean, integer) from public, anon, authenticated;
grant execute on function public.mcp_read_sql(text, integer, integer) to service_role;
grant execute on function public.mcp_write(text, text, text, jsonb, jsonb, boolean, integer) to service_role;
