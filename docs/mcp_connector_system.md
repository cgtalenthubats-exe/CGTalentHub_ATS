# MCP Connector (cgats) — AI assistant สำหรับ recruiter ผ่าน Claude / ChatGPT

> อ่านก่อนทุกครั้งที่แตะ `/api/mcp`, `src/lib/mcp/*`, คู่มือ/playbook ของ AI หรือตาราง `mcp_audit_log`
> v2 สร้างเมื่อ 2026-12-08 (branch `feat/mcp-v2`) ต่อจาก v1 (read-only, commits 598ebc7 / d7430fe)

---

## เป้าหมาย (เจ้าของตัดสินใจแล้ว)

- **Ultimate goal:** AI assistant ที่ทำงานแทน recruiter ได้มากที่สุด และเป็นตัวช่วยพาทีมไปสู่ AI transformation
- **MCP = พื้นที่กลางสำหรับดูและแก้ข้อมูล ATS** ส่วนงานที่ AI ฝั่ง client ทำเองได้ (web search, ไฟล์, slide, report, วิเคราะห์) ให้ client ทำเอง ไม่ต้องสร้างใน server
- **แกนหลักคือ "ความรู้":** AI ต้องเข้าใจโครงสร้าง DB ความเชื่อมโยง และนิยามธุรกิจ จึงจะช่วยงานได้และไม่บันทึกข้อมูลผิด
- **ไม่แบ่งสิทธิ์:** user ที่อยู่ใน whitelist ทุกคนเป็น owner ความปลอดภัยมาจาก preview → user ตรวจ → confirm ไม่ได้มาจากการห้ามทำ
- ทุกการเขียนต้องบันทึก **ชื่อ user + via AI** (`<real_name> (via AI · Claude)`)
- **ข้อมูลเงินเดือน:** เปิดให้อ่านได้ แต่ AI ต้องเตือนและให้ user ยืนยันก่อนทุกครั้ง
- **SQL อ่านอิสระ ไม่จำกัดแถว:** ใช้วิธีแบ่งหน้าส่งจนครบ และ AI แจ้ง user เมื่อข้อมูลเยอะ
- **n8n ใช้แค่ 2 workflow:** `Candidate Refresh` และ `CSV Upload` (LinkedIn URL → Apify) ไม่ใช้ n8n สำหรับ web search, org chart, report หรือดึงข้อมูล DB
- **Vercel `maxDuration` = 60s** สำหรับช่วง pilot
- **user ทุกคนใช้ plan Pro (Claude + ChatGPT):** ChatGPT Pro ใช้ custom MCP ได้แค่อ่าน/fetch จึงต้องบันทึกผ่าน Claude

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
| `src/lib/mcp/sensitive.ts` | ตรวจจับข้อมูลเงินเดือน + block ตาราง credential |
| `src/lib/mcp/skill.ts` + `src/app/api/mcp-skill/route.ts` | Claude Skill (zip ดาวน์โหลดได้เฉพาะ user ที่ login แล้ว) |
| `src/components/settings/ai-connector-guide.tsx` | หน้า Settings → AI Connector (วิธีติดตั้ง + ปิดการ train) |
| `supabase/migrations/20261208100000_mcp_v2_audit_and_sql.sql` | `mcp_audit_log`, `mcp_read_sql`, `mcp_write` |

## Tools (15 ตัว)

| Tool | ประเภท | หมายเหตุ |
|---|---|---|
| get_ats_guide, get_playbook | อ่าน | ความรู้ |
| run_sql | อ่าน | SQL อิสระ, หน้าละ 500 แถว (สูงสุด 2000), ตัดที่ ~300k ตัวอักษรแล้วใช้ next_offset ต่อ |
| search_candidates | อ่าน | engine เดียวกับ /ai-search-demo |
| get_candidate_profile | อ่าน | ตัด compensation ออก ยกเว้น include_compensation + acknowledge_sensitive; status ปัจจุบันมาจาก status_log |
| list_jrs, get_jr | อ่าน | get_jr ใช้ status ล่าสุดจาก status_log (ไม่ใช้ temp_status) |
| check_candidates_exist | อ่าน | กติกาเดียวกับ CSV upload (`find_duplicate_candidates`) |
| preview_write | อ่าน (rollback) | ChatGPT ก็ preview ได้; เก็บ preview ใน audit log อายุ 30 นาที |
| commit_write | เขียน | เฉพาะคนที่สร้าง preview; เช็คจำนวนแถวซ้ำ ถ้าไม่ตรงจะขึ้น Conflict |
| add_candidates_to_jr | เขียน | `confirm=false` = preview; มี blacklist/ซ้ำ check |
| update_jr_status | เขียน | เขียน status_log; Successful Placement ทำผ่านเว็บเท่านั้น |
| set_primary_experience | เขียน | ใช้ action เดิม |
| refresh_candidates | เขียน + n8n | ไม่จำกัดจำนวน |
| import_linkedin_profiles | เขียน + n8n | ใช้ `processCsvUpload` (ต้องมีชื่อ + LinkedIn) คืน candidate_id ใหม่ |

## กติกาความปลอดภัยที่ฝังในโค้ด

- **static token (`MCP_API_TOKEN`) = อ่านอย่างเดียว** เพราะไม่รู้ว่าใครใช้ ส่วน user จริงใช้ OAuth เท่านั้น
- **`MCP_DEV_AS_EMAIL`:** ให้ static token ทำตัวเป็น user คนหนึ่งได้ ทำงานเฉพาะ `NODE_ENV=development` ใช้ทดสอบในเครื่อง
- **`mcp_read_sql`:** ห่อ query เป็น sub-select (ใส่ DML หรือหลายคำสั่งไม่ได้) และตั้ง `transaction_read_only=on` (function ที่ query เรียกก็เขียนไม่ได้)
- **`mcp_write`:** รันเฉพาะตาราง public, ห้ามแตะ `mcp_audit_log`, update/delete ต้องมี WHERE และห้ามมี `;` ตอน preview รันจริงแล้ว rollback (ตัวแปร plpgsql ไม่ถูก rollback จึงได้ค่า before/after)
- **function ทั้งสอง:** `execute` ได้เฉพาะ `service_role` (revoke จาก anon/authenticated แล้ว)
- **block การอ่าน:** `n8n_configs`, `auth.*`, `vault.*`, `storage.objects`, `mcp_audit_log`
- **ตรวจจับข้อมูลเงินเดือน** ทั้งจากข้อความ SQL และจากชื่อคอลัมน์ในผลลัพธ์ (จับ `SELECT *` ได้) ข้อจำกัด: ถ้า query ใช้ alias อ้อมอาจหลุดได้ แต่ทุกครั้งที่ ack มีบันทึกใน audit log
- **เติมคอลัมน์ who อัตโนมัติ:** ตอน insert (status_log, jr_candidates.added_by, reference_checks.checked_by ฯลฯ) และ `Candidate Profile.modify_date` ตอน update

## ข้อจำกัดที่รู้แล้ว

- แต่ละ tool call ต้องเสร็จใน 60s (query หนักต้อง aggregate หรือแบ่งทำ)
- refresh และ import ทำงาน async ใน n8n ผลจะตามมาภายหลัง
- **ChatGPT Pro:** อ่าน + preview_write ได้ แต่ commit และ tools เขียนอื่นใช้ไม่ได้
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
- audit log มี 2 แถวจากการทดสอบ (id 1–2)

## งานต่อ / ไอเดีย

- **pilot:** ทดสอบกับ Claude.ai จริง 1–2 คน (OAuth + skill) แล้วปรับคู่มือตามคำถามที่ AI ตอบพลาด
- หน้า admin สำหรับดู `mcp_audit_log`
- export ไฟล์ใหญ่ฝั่ง server (ตัดออกไปก่อน ให้ client ทำเอง)
- normalize `list_type` (ตัดสินใจเลื่อนไปก่อน เพราะโค้ดหลายไฟล์ใช้สะกดปนกัน ต้อง audit พร้อมกัน)
- Storage bucket ทุกอันเป็น public รวม `resumes` / `pre_screen_logs` ควร audit แยก
- `n8n_configs` เก็บ Google AI API key เป็น plaintext ควรย้ายไป env

*Last updated: 2026-12-08 | MCP Connector v2*
