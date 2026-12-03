#!/usr/bin/env python3
"""Render the repository design book as a paginated PDF.

python scripts/render-design-book.py --font /path/to/CJK-capable.ttf
Install scripts/requirements-docs.txt into a disposable virtual environment.
"""
import argparse
import hashlib
import html
import re
from pathlib import Path
from urllib.parse import quote, urljoin

import markdown
from bs4 import BeautifulSoup, NavigableString
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate, Frame, PageTemplate, Paragraph, Spacer, PageBreak,
    Table, TableStyle, Flowable, KeepTogether,
)
from reportlab.platypus.tableofcontents import TableOfContents

ROOT = Path(__file__).resolve().parents[1]
GREEN = colors.HexColor("#087F5B")
INK = colors.HexColor("#17352E")
MUTED = colors.HexColor("#55746A")
LIGHT = colors.HexColor("#EDF6F1")
WIDTH = A4[0] - 88
STYLES = {}

class DesignDoc(BaseDocTemplate):
    def __init__(self, path):
        super().__init__(str(path), pagesize=A4, leftMargin=44, rightMargin=44,
                         topMargin=48, bottomMargin=46,
                         title="agent-chat-sol API 与架构设计书", author="agent-chat-sol")
        self.addPageTemplates(PageTemplate(id="standard", frames=[Frame(44,46,WIDTH,A4[1]-94,
            leftPadding=0,rightPadding=0,topPadding=0,bottomPadding=0)], onPage=self.chrome))

    def chrome(self, canvas, doc):
        if doc.page == 1:
            return
        canvas.saveState()
        canvas.setStrokeColor(colors.HexColor("#CFDFD7"))
        canvas.line(44, A4[1]-31, A4[0]-44, A4[1]-31)
        canvas.setFont("Body", 8)
        canvas.setFillColor(MUTED)
        canvas.drawString(44,A4[1]-24,"agent-chat-sol  /  API 与架构设计")
        canvas.drawRightString(A4[0]-44,27,f"{doc.page}  /  v1.0")
        canvas.drawString(44,27,"设计基线 · Multica v0.4.29 · 2026-10-18")
        canvas.restoreState()

    def afterFlowable(self, flowable):
        if isinstance(flowable, Paragraph) and flowable.style.name in ("H1","H2"):
            title=flowable.getPlainText()
            if title == "阅读目录":
                return
            key="h-"+hashlib.sha1(title.encode()).hexdigest()[:16]
            level=0 if flowable.style.name=="H1" else 1
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(title,key,level=level,closed=False)
            self.notify("TOCEntry",(level,title,self.page,key))

class ArchitectureDiagram(Flowable):
    def __init__(self):
        super().__init__(); self.width=WIDTH; self.height=222
    def draw(self):
        c=self.canv
        def box(x,y,w,h,title,sub=""):
            c.setFillColor(LIGHT);c.setStrokeColor(colors.HexColor("#BDD9CB"))
            c.roundRect(x,y,w,h,7,fill=1,stroke=1)
            c.setFillColor(INK);c.setFont("Body",10)
            c.drawCentredString(x+w/2,y+h/2+ (4 if sub else -3),title)
            if sub:
                c.setFont("Body",8);c.setFillColor(MUTED);c.drawCentredString(x+w/2,y+9,sub)
        def arrow(x1,y1,x2,y2):
            c.setStrokeColor(GREEN); c.setLineWidth(1); c.line(x1,y1,x2,y2)
            if y2<y1: c.line(x2,y2,x2-3,y2+5);c.line(x2,y2,x2+3,y2+5)
            if x2>x1: c.line(x2,y2,x2-5,y2-3);c.line(x2,y2,x2-5,y2+3)
        box(0,174,WIDTH,40,"React 页面与业务控制器","主题 Tokens / 微信首期 / QQ、WhatsApp 后续")
        box(0,115,WIDTH,40,"Agent Chat BFF + 应用服务","正常用户会话 / 群协作 / 动态索引 / SSE")
        arrow(WIDTH/2,174,WIDTH/2,155)
        box(0,56,WIDTH*.64,40,"领域端口与能力合同")
        box(WIDTH*.68,56,WIDTH*.32,40,"独立 PostgreSQL")
        arrow(WIDTH*.32,115,WIDTH*.32,96);arrow(WIDTH*.84,115,WIDTH*.84,96)
        box(0,0,WIDTH*.46,36,"Multica Adapter","v0.4.29 / c670e054")
        box(WIDTH*.5,0,WIDTH*.5,36,"Paperclip Adapter","未来实现；能力逐项核验")
        arrow(WIDTH*.2,56,WIDTH*.2,36);arrow(WIDTH*.6,56,WIDTH*.6,36)

class SequenceDiagram(Flowable):
    def __init__(self):
        super().__init__();self.width=WIDTH;self.height=218
    def draw(self):
        c=self.canv; xs=[40,177,324,464]
        for x,label in zip(xs,["用户","BFF","自有数据库","Multica"]):
            c.setFillColor(INK);c.setFont("Body",9);c.drawCentredString(x,203,label)
            c.setStrokeColor(colors.HexColor("#BDD1C6"));c.setDash(2,3);c.line(x,8,x,190);c.setDash()
        arrows=[(0,1,176,"消息 + 幂等键"),(1,2,150,"事务保存消息 / ledger"),
                (1,0,124,"accepted + commandId"),(1,3,98,"授权后发送到独立 lane"),
                (3,1,72,"message_id / task_id"),(1,2,46,"保存回执并去重"),
                (1,0,20,"SSE 状态 / 结果卡片")]
        for a,b,y,label in arrows:
            x1,x2=xs[a],xs[b];c.setStrokeColor(GREEN);c.line(x1,y,x2,y)
            sign=1 if x2>x1 else -1;c.line(x2,y,x2-sign*5,y+3);c.line(x2,y,x2-sign*5,y-3)
            c.setFont("Body",8);c.setFillColor(INK);c.drawCentredString((x1+x2)/2,y+5,label)

def inline(node, base):
    if isinstance(node,NavigableString):
        return html.escape(str(node).replace("\u2011","-").replace("\u2013","-"))
    inner="".join(inline(n,base) for n in node.children)
    if node.name in ("strong","b"): return f'<b>{inner}</b>'
    if node.name in ("em","i"): return f'<i>{inner}</i>'
    if node.name=="a":
        url=node.get("href","")
        if not url.startswith(("https://","http://")):
            url=urljoin(base,url)
        url=quote(url,safe=":/?=&%#@+,-._~")
        return f'<link href="{html.escape(url,quote=True)}" color="#087F5B">{inner}</link>'
    if node.name=="br": return "<br/>"
    return inner

def blocks(source, base, appendix=False):
    parsed=BeautifulSoup(markdown.markdown(source,extensions=["tables","fenced_code","sane_lists"]),"html.parser")
    out=[]
    for el in parsed.children:
        if isinstance(el,NavigableString):continue
        if re.match(r"h[1-6]",el.name):
            level=int(el.name[1])
            if level==1 and not appendix:continue
            if level==1 and appendix:level=2
            key="H1" if level==2 else "H2"
            out.append(Paragraph(inline(el,base),STYLES[key]))
        elif el.name=="p":out.append(Paragraph(inline(el,base),STYLES["Body"]))
        elif el.name in ("ul","ol"):
            for i,item in enumerate(el.find_all("li",recursive=False),1):
                prefix=f"{i}. " if el.name=="ol" else "• "
                out.append(Paragraph(prefix+inline(item,base),STYLES["List"]))
        elif el.name=="pre":
            code=el.code; text=el.get_text()
            if code and "language-mermaid" in code.get("class",[]):
                out.append(ArchitectureDiagram() if "flowchart" in text else SequenceDiagram())
                out.append(Spacer(1,12))
            else:
                out.append(Paragraph(html.escape(text).replace("\n","<br/>").replace(" ","&#160;"),STYLES["Code"]))
        elif el.name=="table":
            rows=[]
            for tr in el.find_all("tr"):
                rows.append([Paragraph(inline(td,base),STYLES["Cell"]) for td in tr.find_all(["td","th"],recursive=False)])
            n=len(rows[0]);weights={2:[.27,.73],3:[.22,.43,.35],4:[.18,.26,.30,.26],5:[.12,.19,.32,.27,.10],6:[.17,.10,.21,.15,.18,.19]}.get(n,[1/n]*n)
            if n==4 and "证据" in rows[0][-1].getPlainText():
                weights=[.17,.36,.39,.08]
            if n==4 and "不允许" in rows[0][-1].getPlainText():
                weights=[.15,.21,.30,.34]
            if appendix and n==4:weights=[.24,.25,.26,.25]
            table=Table(rows,colWidths=[WIDTH*w for w in weights],repeatRows=1,hAlign="LEFT")
            table.setStyle(TableStyle([
                ("BACKGROUND",(0,0),(-1,0),colors.HexColor("#DCEEE4")),
                ("ROWBACKGROUNDS",(0,1),(-1,-1),[colors.white,colors.HexColor("#F5F9F6")]),
                ("VALIGN",(0,0),(-1,-1),"TOP"),
                ("LEFTPADDING",(0,0),(-1,-1),7),("RIGHTPADDING",(0,0),(-1,-1),7),
                ("TOPPADDING",(0,0),(-1,-1),7),("BOTTOMPADDING",(0,0),(-1,-1),7),
                ("LINEBELOW",(0,0),(-1,0),.7,colors.HexColor("#ACCDBB")),
                ("LINEBELOW",(0,1),(-1,-1),.25,colors.HexColor("#DBE6DF")),
            ]))
            out += [table,Spacer(1,12)]
    return out

def main():
    parser=argparse.ArgumentParser();parser.add_argument("--font",required=True)
    parser.add_argument("--output",default=str(ROOT/"output/pdf/agent-chat-sol-api-architecture-v1.pdf"))
    args=parser.parse_args()
    pdfmetrics.registerFont(TTFont("Body",args.font))
    pdfmetrics.registerFontFamily("Body",normal="Body",bold="Body",italic="Body",boldItalic="Body")
    for name,size,leading,color in [("Body",10,16,INK),("List",10,16,INK),("H1",17,24,GREEN),("H2",12,19,INK),("Cell",8,12,INK),("Code",8.2,12,MUTED)]:
        STYLES[name]=ParagraphStyle(name,fontName="Body",fontSize=size,leading=leading,textColor=color,
            wordWrap="CJK",splitLongWords=True,alignment=TA_LEFT,spaceAfter=9 if name not in ("Cell",) else 0,
            spaceBefore=15 if name.startswith("H") else 0,keepWithNext=name.startswith("H"),
            borderPadding=8 if name=="Code" else 0,backColor=LIGHT if name=="Code" else None)
    title=ParagraphStyle("CoverTitle",parent=STYLES["Body"],fontSize=30,leading=44,textColor=INK)
    coverLabel=ParagraphStyle("CoverLabel",parent=STYLES["H2"])
    story=[Spacer(1,52),Paragraph("AGENT CHAT SOL",coverLabel),Spacer(1,18),
           Paragraph("API 与架构<br/>设计书",title),Spacer(1,24),
           Paragraph("原型驱动 · 可替换 Agent 后台 · 可切换视觉主题",coverLabel),
           Spacer(1,18),Paragraph("版本 1.0  |  2026 年 10 月 18 日",STYLES["Body"]),Spacer(1,32)]
    cards=[("首期后端","Multica v0.4.29 / c670e054"),("首期主题","微信 PC 风格；QQ、WhatsApp 后续"),
           ("替换边界","领域端口 + Provider Adapter + 能力合同"),("交付状态","设计基线已建立，应用尚未实现或部署")]
    for label,value in cards:
        story.append(Paragraph(f'<font color="#087F5B">{label}</font>　{value}',STYLES["Body"]))
    story += [Spacer(1,36),Paragraph('仓库：<link href="https://github.com/crowluya/agent-chat-sol" color="#087F5B">github.com/crowluya/agent-chat-sol</link>',STYLES["Body"]),PageBreak(),Paragraph("阅读目录",STYLES["H1"])]
    toc=TableOfContents();toc.levelStyles=[ParagraphStyle("T0",parent=STYLES["Body"],fontSize=10,leading=17,spaceBefore=5),ParagraphStyle("T1",parent=STYLES["Body"],fontSize=8.5,leading=13,leftIndent=15,textColor=MUTED)]
    story += [toc,PageBreak()]
    docs=ROOT/"docs"
    story += blocks((docs/"API与架构设计书.md").read_text(),"https://github.com/crowluya/agent-chat-sol/blob/main/docs/")
    story += [PageBreak(),Paragraph("附录 A  新增 BFF 接口合同",STYLES["H1"])]
    bff=(docs/"api/agent-chat-bff.md").read_text();bff=bff[bff.index("\n\n")+2:]
    story += blocks(bff,"https://github.com/crowluya/agent-chat-sol/blob/main/docs/api/",appendix=True)
    story += [PageBreak(),Paragraph("附录 B  原型页面对照",STYLES["H1"])]
    matrix=(docs/"原型页面矩阵.md").read_text();matrix=matrix[matrix.index("\n\n")+2:]
    story += blocks(matrix,"https://github.com/crowluya/agent-chat-sol/blob/main/docs/",appendix=True)
    output=Path(args.output);output.parent.mkdir(parents=True,exist_ok=True)
    DesignDoc(output).multiBuild(story)
    print(output)

if __name__=="__main__":main()
