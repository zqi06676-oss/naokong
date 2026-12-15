import docx
for p in ["脑控攻防竞技场_期末报告.docx","脑控攻防竞技场_技术实现说明.docx"]:
    d=docx.Document(p)
    print("="*30,p,"paras",len(d.paragraphs))
    for i,par in enumerate(d.paragraphs):
        t=par.text.strip()
        if t:
            print(i, "["+par.style.name+"]", t[:160])
