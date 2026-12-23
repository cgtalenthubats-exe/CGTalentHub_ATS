"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Bot, Check, Copy, Download, ShieldAlert } from "lucide-react";

const EXAMPLES = [
    "หา GM โรงแรม 5 ดาวที่อยู่ภูเก็ต ทั้งใน DB และจาก internet แล้วทำ longlist ให้",
    "สรุปสถานะ JR000270 ว่าใครค้างอยู่ stage ไหนนานเกิน 2 สัปดาห์",
    "ทำ talent map ตำแหน่ง Director of Sales ของเครือ Marriott ในกรุงเทพ",
    "เปลี่ยน status ของ 3 คนนี้ใน JR เป็น Approached",
    "refresh profile ทุกคนใน JR000270",
    "เปิด JR ใหม่ตำแหน่ง Hotel Manager ของ Centara ช่วยร่าง JD ให้ด้วย",
    "เพิ่มประสบการณ์งานล่าสุดของ C00123 และเปลี่ยนรูปจากเว็บโรงแรม",
    "ทำ slide สรุป top profile ของ JR นี้ พร้อมรูป",
];

export function AiConnectorGuide() {
    const [url, setUrl] = useState("");
    const [copied, setCopied] = useState(false);

    useEffect(() => setUrl(`${window.location.origin}/api/mcp`), []);

    const copy = async () => {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
    };

    return (
        <div className="space-y-4">
            <Card className="border-slate-200">
                <CardHeader>
                    <CardTitle className="text-lg flex items-center gap-2">
                        <Bot className="w-5 h-5 text-indigo-500" /> AI Connector (Claude / ChatGPT)
                    </CardTitle>
                    <CardDescription>
                        ต่อ CG-ERS เข้ากับ Claude หรือ ChatGPT ของคุณ ให้ AI ช่วยค้นข้อมูล หาคนจาก internet ทำ research ทำ report
                        และอัปเดตข้อมูลแทนได้ ทุกการแก้ไขต้องผ่านการยืนยันของคุณ และถูกบันทึกเป็นชื่อคุณ (via AI)
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="text-sm font-semibold text-slate-700">Connector URL</div>
                    <div className="flex gap-2">
                        <code className="flex-1 rounded-md border bg-slate-50 px-3 py-2 text-sm text-slate-800 break-all">{url}</code>
                        <Button variant="outline" size="sm" onClick={copy} className="gap-1">
                            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />} {copied ? "Copied" : "Copy"}
                        </Button>
                    </div>
                </CardContent>
            </Card>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Card className="border-slate-200">
                    <CardHeader>
                        <CardTitle className="text-base">Claude (อ่านและแก้ไขข้อมูลได้)</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3 text-sm text-slate-700">
                        <ol className="list-decimal pl-5 space-y-1">
                            <li>claude.ai → Settings → Connectors → Add custom connector</li>
                            <li>ตั้งชื่อ <b>cgats</b> แล้ววาง Connector URL ด้านบน</li>
                            <li>กด Connect → login Google ด้วยบัญชีที่ใช้เข้า CG-ERS → กดอนุญาต</li>
                            <li>ดาวน์โหลด Skill ด้านล่าง → Settings → Capabilities → Skills → Upload skill</li>
                        </ol>
                        <a href="/api/mcp-skill">
                            <Button size="sm" className="gap-1"><Download className="w-4 h-4" /> Download Claude Skill (.zip)</Button>
                        </a>
                        <p className="text-xs text-slate-500">
                            Skill ช่วยให้ Claude เรียกคู่มือได้แม่นขึ้น (ไม่บังคับ) · อัปโหลดครั้งเดียวพอ — วิธีการทำงานจริงอยู่บน server ถ้าเราปรับปรุง ทุกคนได้ของใหม่ทันที
                        </p>
                    </CardContent>
                </Card>

                <Card className="border-slate-200">
                    <CardHeader>
                        <CardTitle className="text-base">ChatGPT (อ่านและแก้ไขข้อมูลได้)</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3 text-sm text-slate-700">
                        <ol className="list-decimal pl-5 space-y-1">
                            <li>chatgpt.com (เว็บ) → <b>Plugins</b> → ปุ่ม <b>+</b> → <b>Add custom MCP server</b></li>
                            <li>ตั้งชื่อ <b>cgats</b> แล้ววาง Connector URL ด้านบนในช่อง Connection</li>
                            <li>Authentication เลือก <b>OAuth</b> → ติ๊กยอมรับคำเตือน → <b>Create</b></li>
                            <li>login Google ด้วยบัญชีที่ใช้เข้า CG-ERS → กดอนุญาต</li>
                            <li>ในแชทใหม่ กด + แล้วเลือก cgats ก่อนสั่งงาน</li>
                        </ol>
                        <p className="text-xs text-slate-500">
                            ไม่ต้องติดตั้ง Skill — คู่มือและวิธีทำงานส่งมาจาก server อัตโนมัติ · ใช้ได้บนเว็บ (ยังไม่รองรับแอปมือถือ) ·
                            ถ้าเมนูต่างจากนี้ ให้หาคำว่า "custom MCP" / "Connectors" ใน Settings · เมื่อเราเพิ่ม tool ใหม่ ให้กด refresh ที่ connector
                        </p>
                    </CardContent>
                </Card>
            </div>

            <Card className="border-amber-200 bg-amber-50/40">
                <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                        <ShieldAlert className="w-4 h-4 text-amber-600" /> ทำก่อนใช้งาน: ปิดการนำข้อมูลไป train
                    </CardTitle>
                </CardHeader>
                <CardContent className="text-sm text-slate-700 space-y-1">
                    <p>ข้อมูล candidate เป็นข้อมูลส่วนบุคคล แพ็กเกจรายบุคคลอาจนำบทสนทนาไป train model เป็นค่าเริ่มต้น</p>
                    <ul className="list-disc pl-5 space-y-1">
                        <li><b>Claude:</b> Settings → Privacy → ปิดการใช้แชทเพื่อพัฒนา model</li>
                        <li><b>ChatGPT:</b> Settings → Data controls → ปิด &quot;Improve the model for everyone&quot;</li>
                    </ul>
                    <p>ทุกการแก้ไข AI จะแสดงสิ่งที่จะเปลี่ยนให้ดูก่อน และบันทึกจริงเมื่อคุณตอบตกลงเท่านั้น</p>
                </CardContent>
            </Card>

            <Card className="border-slate-200">
                <CardHeader>
                    <CardTitle className="text-base">ลองสั่งแบบนี้</CardTitle>
                </CardHeader>
                <CardContent>
                    <ul className="list-disc pl-5 space-y-1 text-sm text-slate-700">
                        {EXAMPLES.map((e) => <li key={e}>{e}</li>)}
                    </ul>
                    <p className="text-xs text-slate-500 mt-3">
                        ข้อจำกัด: แต่ละคำสั่งต้องเสร็จใน 60 วินาที · ข้อมูลเยอะมาก AI จะสรุปจาก DB หรือแบ่งดึงเป็นชุด ·
                        refresh / import ทำงานเบื้องหลังที่ n8n ผลจะตามมาภายหลัง · ข้อมูลจากเว็บควรตรวจซ้ำก่อนใช้
                    </p>
                </CardContent>
            </Card>
        </div>
    );
}
