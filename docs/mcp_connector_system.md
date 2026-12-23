# MCP Connector (cgats) — AI assistant สำหรับ recruiter ผ่าน Claude / ChatGPT

> อ่านก่อนทุกครั้งที่แตะ `/api/mcp`, `src/lib/mcp/*`, คู่มือ/playbook ของ AI หรือตาราง `mcp_audit_log`
> v2 สร้างเมื่อ 2026-12-08 (branch `feat/mcp-v2`) ต่อจาก v1 (read-only, commits 598ebc7 / d7430fe)
> v1.5 (commit 7d648bc, deploy แล้ว) = v1 + create/update/delete JR และ candidate — ใช้ทดสอบว่า ChatGPT Pro เขียนได้ → **ได้จริง**

---

## เป้าหมาย (เจ้าของตัดสินใจแล้ว)

- **Ultimate goal:** AI assistant ที่ทำงานแทน recruiter ได้มากที่สุด และเป็นตัวช่วยพาทีมไปสู่ AI transformation
- **MCP = พื้นที่กลางสำหรับดูและแก้ข้อมูล ATS** ส่วนงานที่ AI ฝั่ง client ทำเองได้ (web search, ไฟล์, slide, report, วิเคราะห์) ให้ client ทำเอง ไม่ต้องสร้างใน server
- **แกนหลักคือ "ความรู้":** AI ต้องเข้าใจโครงสร้าง DB ความเชื่อมโยง และนิยามธุรกิจ จึงจะช่วยงานได้และไม่บันทึกข้อมูลผิด
- **ไม่แบ่งสิทธิ์:** user ที่อยู่ใน whitelist ทุกคนเป็น owner ความปลอดภัยมาจาก preview → user ตรวจ → confirm ไม่ได้มาจากการห้ามทำ
- ทุกการเขียนต้องบันทึก **ชื่อ user + via AI** (`<real_name> (via AI · Claude)`)
- **ข้อมูลเงินเดือน:** ไม่ใช่ข้อมูลลับสำหรับ user กลุ่มนี้ (recruiter เป็นผู้รับผิดชอบ) — ไม่มีการกั้นหรือเตือน (เปลี่ยนจากเดิม 2026-12-08)
- **SQL อ่านอิสระ ไม่จำกัดแถว:** ใช้วิธีแบ่งหน้าส่งจนครบ และ AI แจ้ง user เมื่อข้อมูลเยอะ
- **n8n ใช้แค่ 2 workflow:** `Candidate Refresh` และ `CSV Upload` (LinkedIn URL → Apify) ไม่ใช้ n8n สำหรับ web search, org chart, report หรือดึงข้อมูล DB
- **Vercel `maxDuration` = 60s** สำหรับช่วง pilot
- **user ทุกคนใช้ plan Pro (Claude + ChatGPT):** ทดสอบแล้ว 2026-12-08 ChatGPT Pro เรียก tool เขียนผ่าน MCP ของเราได้ (audit "via AI · ChatGPT") → ใช้ MCP ตัวเดียวทั้งสองฝั่ง ไม่ใช้ Supabase plugin (ข้าม auth/identity/n8n) และไม่ต้องทำลิงก์อนุมัติ
- **หลักการ:** ให้ "ความรู้" กับ AI ใน guide แทนการสร้าง tool/ข้อห้ามเพิ่ม — สร้าง tool เฉพาะเมื่อมีสิ่งที่ AI ทำเองไม่ได้ (ยิง webhook, จองเลข ID, ดาวน์โหลดไฟล์เข้า storage, เทียบข้อมูลตอน commit)

## สถาปัตยกรรม

```
Claude.ai / ChatGPT  ──OAuth (Supabase Auth, Google login, whitelist user_profiles)──▶  /api/mcp  (Vercel, mcp-handler)
                                                                                        │ runWithActor(email → real_name → label)
                                                                                        ▼
                                                                         src/lib/mcp/tools.ts  ──▶ Supabase (service role)
                                                                                        │            ├─ rpc mcp_read_sql  (read-only txn)
                                                                                        │            ├─ rpc mcp_write     (preview/commit)
                                                                                        │            └─ mcp_audit_log
                                                                                        └──▶ server actions เดิม (bulkAddCandidatesToJR,
                                                                                             batchUpdateCandidateStatus, setPrimaryExperience,
                                                                                             triggerCandidateRefresh, processCsvUpload → n8n)
```

**AI รู้เรื่องระบบผ่าน 4 ชั้น**
1. `SERVER_INSTRUCTIONS` — โหลดทุกแชท สั่งให้เรียก guide ก่อน
2. คำอธิบายของแต่ละ tool
3. `get_ats_guide(topic)` — คู่มือเต็ม ([src/lib/mcp/guide.ts](../src/lib/mcp/guide.ts)) topics: overview, schema, glossary, sql, data_quality, writing, media
4. `get_playbook(name)` — วิธีทำงานทีละขั้น ([src/lib/mcp/playbooks.ts](../src/lib/mcp/playbooks.ts))

**แก้คู่มือหรือ playbook ใน repo แล้ว deploy ทุกคนได้ฉบับใหม่ในแชทถัดไปทันที ไม่ต้องติดตั้งใหม่**

## ไฟล์

| ไฟล์ | หน้าที่ |
|---|---|
| `src/app/api/mcp/route.ts` | endpoint, auth, ผูก actor, instructions |
| `src/lib/mcp/auth.ts` | static token หรือ Supabase OAuth token + whitelist |
| `src/lib/mcp/context.ts` | AsyncLocalStorage actor, `audit()` |
| `src/lib/mcp/tools.ts` | tools ทั้งหมด |
| `src/lib/mcp/guide.ts` | คู่มือ AI + `SERVER_INSTRUCTIONS` |
| `src/lib/mcp/playbooks.ts` | playbooks |
| `src/lib/mcp/write-tools.ts` | JR / candidate / photo tools (v1.5 + set_candidate_photo) |
| `src/lib/mcp/sensitive.ts` | block ตาราง credential (เงินเดือนไม่กั้นแล้ว) |
| `src/lib/mcp/links.ts` | URL pattern ของหน้าเว็บ (origin มาจาก request ผ่าน actor context) — แก้ route ของหน้าเว็บต้องแก้ที่นี่ที่เดียว |
| `src/lib/mcp/skill.ts` + `src/app/api/mcp-skill/route.ts` | Claude Skill (zip ดาวน์โหลดได้เฉพาะ user ที่ login แล้ว) |
| `src/components/settings/ai-connector-guide.tsx` | หน้า Settings → AI Connector (วิธีติดตั้ง + ปิดการ train) |
| `supabase/migrations/20261208100000_mcp_v2_audit_and_sql.sql` | `mcp_audit_log`, `mcp_read_sql`, `mcp_write` |

## Tools (23 ตัว)

| Tool | ประเภท | หมายเหตุ |
|---|---|---|
| get_ats_guide, get_playbook | อ่าน | ความรู้ |
| run_sql | อ่าน | SQL อิสระ, หน้าละ 500 แถว (สูงสุด 2000), ตัดที่ ~300k ตัวอักษรแล้วใช้ next_offset ต่อ |
| search_candidates | อ่าน | engine เดียวกับ /ai-search-demo |
| get_candidate_profile | อ่าน | รวม compensation; status ปัจจุบันมาจาก status_log |
| list_jrs, get_jr | อ่าน | get_jr ใช้ status ล่าสุดจาก status_log (ไม่ใช้ temp_status) |
| check_candidates_exist | อ่าน | กติกาเดียวกับ CSV upload (`find_duplicate_candidates`) |
| get_ats_link | อ่าน | สร้างลิงก์หน้าเว็บ (candidate / jr / jr_candidate / org_chart) ตรวจว่ามี record จริงก่อนคืน; org chart ค้นด้วยชื่อบริษัทได้ (หลาย chart → ให้ AI ถาม user) คืน `chart_file` ต้นฉบับด้วย; tool อ่านอื่น (search_candidates, get_candidate_profile, list_jrs, get_jr, check_candidates_exist) ใส่ `url` ทุกแถวอยู่แล้ว |
| preview_write | อ่าน (rollback) | ChatGPT ก็ preview ได้; เก็บ preview ใน audit log อายุ 30 นาที |
| commit_write | เขียน | เฉพาะคนที่สร้าง preview; ก่อนบันทึกเทียบแถวปัจจุบันกับตอน preview ทุกช่อง ถ้ามีคนแก้ระหว่างนั้น → Conflict ไม่บันทึก |
| add_candidates_to_jr | เขียน | `confirm=false` = preview; มี blacklist/ซ้ำ check |
| update_jr_status | เขียน | เขียน status_log; Successful Placement ทำผ่านเว็บเท่านั้น |
| set_primary_experience | เขียน | ใช้ action เดิม |
| refresh_candidates | เขียน + n8n | ไม่จำกัดจำนวน |
| import_linkedin_profiles | เขียน + n8n | ใช้ `processCsvUpload` (ต้องมีชื่อ + LinkedIn) คืน candidate_id ใหม่ |
| create_jr / update_jr / delete_jr | เขียน | ใช้ action ของเว็บ (เลข JR, webhook "Job Description Upload", closed_date); ลบไม่ได้ถ้ามี placement |
| create_candidate / update_candidate / delete_candidate | เขียน | จองเลขผ่าน `reserve_candidate_ids`, เช็คซ้ำด้วย LinkedIn slug; ลบไม่ได้ถ้ามีประวัติ recruitment (JR, placement, ref, pre-screen, resume); ลบรูปใน avatars ด้วย |
| set_candidate_photo | เขียน | ดาวน์โหลดรูปจาก URL (https, ≤5MB) → bucket `avatars` → ตั้ง photo |

Experience / enhance profile แก้ผ่าน preview_write/commit_write โดย guide (`writing`) สอนกติกาของฟอร์มเว็บ: company_id จาก company_master, Current/Past, วันที่ 'M-YYYY', primary, note ของ country

## กติกาความปลอดภัยที่ฝังในโค้ด

- **static token (`MCP_API_TOKEN`) = อ่านอย่างเดียว** เพราะไม่รู้ว่าใครใช้ ส่วน user จริงใช้ OAuth เท่านั้น
- **`MCP_DEV_AS_EMAIL`:** ให้ static token ทำตัวเป็น user คนหนึ่งได้ ทำงานเฉพาะ `NODE_ENV=development` ใช้ทดสอบในเครื่อง
- **`mcp_read_sql`:** ห่อ query เป็น sub-select (ใส่ DML หรือหลายคำสั่งไม่ได้) และตั้ง `transaction_read_only=on` (function ที่ query เรียกก็เขียนไม่ได้)
- **`mcp_write`:** รันเฉพาะตาราง public, ห้ามแตะ `mcp_audit_log`, update/delete ต้องมี WHERE และห้ามมี `;` ตอน preview รันจริงแล้ว rollback (ตัวแปร plpgsql ไม่ถูก rollback จึงได้ค่า before/after)
- **function ทั้งสอง:** `execute` ได้เฉพาะ `service_role` (revoke จาก anon/authenticated แล้ว)
- **block การอ่าน:** `n8n_configs`, `auth.*`, `vault.*`, `storage.objects`, `mcp_audit_log` · **block การเขียน:** `n8n_configs`, `mcp_audit_log`
- **เติมคอลัมน์ who อัตโนมัติ:** ตอน insert (status_log, jr_candidates.added_by, reference_checks.checked_by ฯลฯ) และ `Candidate Profile.modify_date` ตอน update

## ข้อจำกัดที่รู้แล้ว

- แต่ละ tool call ต้องเสร็จใน 60s (query หนักต้อง aggregate หรือแบ่งทำ)
- refresh และ import ทำงาน async ใน n8n ผลจะตามมาภายหลัง
- **ChatGPT:** ใช้ได้บนเว็บเท่านั้น (ยังไม่รองรับแอปมือถือ); เพิ่ม tool ใหม่แล้วต้องกด refresh connector
- **sandbox ของ client อาจโหลดรูปจาก Supabase ไม่ได้** (Claude ต้องอนุญาต domain, ChatGPT ไม่มี internet) แต่ artifact/HTML แสดงรูปได้
- **ไม่มีปุ่ม undo:** ย้อนกลับเองจาก `mcp_audit_log.before_data`

## ทดสอบแล้ว (2026-12-08, local dev + DB จริง)

- ผ่านแล้ว:
  - tools/list ครบ 15 ตัว
  - run_sql: อ่าน, กั้นเงินเดือน (ทั้งชื่อคอลัมน์และ `SELECT *`), ack แล้วบันทึก audit, block n8n_configs, ใส่ DML แล้วถูกปฏิเสธ
  - search, get_jr (status จาก log), profile (ตัด comp ออกแล้ว), check_candidates_exist
  - preview_write → commit_write (ใช้ค่าเดิม ไม่มีอะไรเปลี่ยนจริง), commit ซ้ำถูกปฏิเสธ, conflict (MCP02)
  - preview ของ add_candidates_to_jr, update_jr_status (Placement ถูก block), refresh, import
- **ยังไม่ได้กด `confirm=true` จริง** ใน add_candidates_to_jr / update_jr_status / set_primary_experience / refresh / import เพราะจะเปลี่ยนข้อมูลจริงหรือเสีย Apify credit แต่ทั้งหมดเรียก server action ตัวเดียวกับหน้าเว็บ
- audit log: id 1–13 มาจากการทดสอบ (local + ChatGPT จริง id 6–9)
- v2 local (2026-12-08): 22 tools, อ่านเงินเดือนได้, block n8n_configs ทั้งอ่าน/เขียน, insert experience → commit, Conflict เมื่อมีคนแก้แถวระหว่าง preview/commit, set_candidate_photo (preview + จริง + ปฏิเสธ URL ที่ไม่ใช่รูป), delete_candidate ลบ experience + ไฟล์รูป, playbook jr-intake

## งานต่อ / ไอเดีย

- ~~ลิงก์อนุมัติสำหรับ ChatGPT~~ ไม่ต้องทำ (ChatGPT Pro เขียนได้)
- **pilot:** ทดสอบกับ Claude.ai จริง 1–2 คน (OAuth + skill) แล้วปรับคู่มือตามคำถามที่ AI ตอบพลาด
- หน้า admin สำหรับดู `mcp_audit_log`
- export ไฟล์ใหญ่ฝั่ง server (ตัดออกไปก่อน ให้ client ทำเอง)
- normalize `list_type` (ตัดสินใจเลื่อนไปก่อน เพราะโค้ดหลายไฟล์ใช้สะกดปนกัน ต้อง audit พร้อมกัน)
- Storage bucket ทุกอันเป็น public รวม `resumes` / `pre_screen_logs` ควร audit แยก
- `n8n_configs` เก็บ Google AI API key เป็น plaintext ควรย้ายไป env

*Last updated: 2026-12-08 | MCP Connector v2 (+ v1.5 merged)*

## ลิงก์หน้าเว็บ & ไฟล์แนบ (2026-12-23)

- ลิงก์: `/candidates/{id}`, `/requisitions/manage?jr_id=`, `/requisitions/manage/candidate/{jr_candidate_id}?jr_id=`, `/org-chart-v2/{upload_id}` (org chart ลิงก์ไปที่ทั้ง chart ไม่ใช่ node)
- ไฟล์แนบเป็น public URL ใน DB: `resume_url`, `resume_uploads`, `interview_feedback.feedback_file`, `pre_screen_log.feedback_file`, `org_chart_uploads.chart_file`, `job_requisitions.feedback_file/generated_jd_file` — ส่งเป็นลิงก์ให้ user ได้เลย
- **ยังไม่มีการอัพโหลด/แทนไฟล์ผ่าน MCP** (มีแค่ `set_candidate_photo` จาก URL) ไอเดีย: `request_file_upload` (signed upload URL) + `attach_file` (preview → confirm) ให้ agent ที่เข้าถึงไฟล์ในเครื่อง (Claude Code/Desktop) อัพโหลดตรงเข้า Storage; limit ขนาดตั้งที่ bucket (`resumes`/`pre_screen_logs` = 5MB PDF) ยังไม่ได้ตัดสินใจ
