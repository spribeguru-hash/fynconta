from __future__ import annotations
import re
import pymupdf

MONEY = re.compile(r"\$?\s*-?\s*(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?|\.\d{2})")
DATE = re.compile(r"\d{2}[/-]\d{2}[/-]\d{4}")

def num(s): return float(s.replace('$','').replace(',','').strip())
def money_words(page, xlo=0, xhi=9999, ylo=0, yhi=9999):
    found=[]
    for x,y,_,_,s,*_ in page.get_text('words'):
        if xlo<=x<=xhi and ylo<=y<=yhi and MONEY.fullmatch(s): found.append((x,y,num(s)))
    return found

def summary_coords(page, labels, mapping, xlo=0, ylo=0, yhi=800, xhi=9999):
    words=page.get_text('words'); out={}
    for key,needles in mapping.items():
        hits=[(x,y) for x,y,_,_,s,*_ in words if ylo<=y<=yhi and xlo<=x<=xhi and s.lower().strip(':') in needles]
        if not hits: continue
        x,y=hits[0]
        vals=[(vx,vy,v) for vx,vy,v in labels if vx>x and abs(vy-y)<5]
        if vals: out[key]=min(vals,key=lambda a:abs(a[1]-y))[2]
    return out

def metadata(doc, bank):
    text='\n'.join(p.get_text() for p in doc); first=doc[0].get_text()
    m={'customer':'','account':'','account_type':'','period_start':'','period_end':'','branch':''}
    if bank=='bancolombia':
        m['customer']=next((' '.join(w[4] for w in sorted([w for w in doc[0].get_text('words') if 100<=w[1]<=120 and w[0]<210],key=lambda w:w[0])).strip() for _ in [0]), '')
        m['account_type']='CUENTA DE AHORROS'
        x=re.search(r'NÚMERO\s+(\d+)',first); m['account']=x.group(1) if x else ''
        x=re.search(r'DESDE:\s*(\d{4}/\d{2}/\d{2}).*?HASTA:\s*(\d{4}/\d{2}/\d{2})',first,re.S); m['period_start'],m['period_end']=x.groups() if x else ('','')
        x=re.search(r'SUCURSAL\s+([A-ZÁÉÍÓÚÑ ]+)',first); m['branch']=x.group(1).strip() if x else ''
    elif bank=='nequi':
        lines=[s.strip() for s in first.splitlines() if s.strip()]
        m['customer']=next((s for s in lines if re.fullmatch(r'[A-ZÁÉÍÓÚÑ ]{8,}',s)), '')
        m['account_type']='Cuenta de ahorro'
        x=re.search(r'Número de cuenta de ahorro:\s*(\d+)',first,re.I); m['account']=x.group(1) if x else ''
        x=re.search(r'(\d{4}/\d{2}/\d{2})\s+a\s+(\d{4}/\d{2}/\d{2})',first); m['period_start'],m['period_end']=x.groups() if x else ('','')
    else:
        x=re.search(r'CUENTA DE AHORROS EMPRESARIAL',first,re.I); m['account_type']='CUENTA DE AHORROS EMPRESARIAL' if x else ''
        x=re.search(r'NÚMERO\s+DE\s+CUENTA:\s*(\d+)',text,re.I); m['account']=x.group(1) if x else ''
        # BBVA statement account holder is printed in the repeated footer.
        x=re.search(r'NOMBRE\s+DEL\s+CLIENTE:\s*(.+)',text,re.I); m['customer']=x.group(1).strip() if x else ''
        x=re.search(r'PERÍODO\s+DESDE:\s*(\d{2}-\d{2}-\d{4})\s+HASTA:\s*(\d{2}-\d{2}-\d{4})',first,re.I); m['period_start'],m['period_end']=x.groups() if x else ('','')
        m['branch']=next((' '.join(w[4] for w in sorted([w for w in doc[0].get_text('words') if 180<=w[1]<=195 and w[0]<150],key=lambda w:w[0])).strip() for _ in [0]), '')
    return m


def statement_presentation(doc, bank, header, summary):
    first=doc[0].get_text(); lines=[x.strip() for x in first.splitlines() if x.strip()]
    def display(v, decimals=2):
        if v is None: return ''
        return f"{v:,.{decimals}f}"
    def summary_rows(keys, labels, decimals=None, counts=None):
        decimals=decimals or {}; counts=counts or {}
        return [{'label':labels[k],'count':counts.get(k,''),'value':display(summary.get(k),decimals.get(k,2))}
                for k in keys if k in summary]
    if bank=='bancolombia':
        addr=next((x for x in lines if x.startswith(('CR ','CL ','CARRERA '))), '')
        city=next((x for x in lines if 'BOGOTA' in x and 'D.C.' in x), '')
        panels=[
          {'title':'Información del titular','rows':[{'label':'Nombre del cliente','value':header['customer']},{'label':'Dirección','value':addr},{'label':'Ciudad','value':city}]},
          {'title':'Información de la cuenta','rows':[{'label':'Tipo de cuenta','value':header['account_type']},{'label':'Número','value':header['account']},{'label':'Sucursal','value':header['branch']},{'label':'Desde','value':header['period_start']},{'label':'Hasta','value':header['period_end']}]}
        ]
        rows=summary_rows(['saldo anterior','total abonos','total cargos','saldo actual','saldo promedio','cuentas por cobrar','intereses pagados','retefuente'],{'saldo anterior':'SALDO ANTERIOR','total abonos':'TOTAL ABONOS','total cargos':'TOTAL CARGOS','saldo actual':'SALDO ACTUAL','saldo promedio':'SALDO PROMEDIO','cuentas por cobrar':'CUENTAS X COBRAR','intereses pagados':'VALOR INTERESES PAGADOS','retefuente':'RETEFUENTE'},{'saldo promedio':0})
        title='ESTADO DE CUENTA'; summary_title='RESUMEN'
    elif bank=='nequi':
        email=next((x for x in lines if re.fullmatch(r'[^ @]+@[^ @]+\.[^ @]+',x)), '')
        panels=[
          {'title':'Extracto de cuenta de ahorro de:','rows':[{'label':'Titular','value':header['customer']},{'label':'Correo electrónico','value':email}]},
          {'title':'Información de la cuenta de ahorro','rows':[{'label':'Número de cuenta de ahorro','value':header['account']},{'label':'Estado de cuenta para el período','value':f"{header['period_start']} a {header['period_end']}"}]}
        ]
        rows=summary_rows(['saldo anterior','total abonos','total cargos','saldo actual','saldo promedio','cuentas por cobrar','intereses pagados','retefuente'],{'saldo anterior':'Saldo anterior','total abonos':'Total abonos','total cargos':'Total cargos','saldo actual':'Saldo actual','saldo promedio':'Saldo promedio','cuentas por cobrar':'Cuentas por cobrar','intereses pagados':'Valor de intereses pagados','retefuente':'Retefuente'})
        title='Extracto de cuenta de ahorro de:'; summary_title='Resumen'
    else:
        office=header.get('branch','')
        address=next((re.sub(r'^DIRECCIÓN:\s*','',x,flags=re.I) for x in lines if x.upper().startswith('DIRECCIÓN:')), '')
        phone=next((re.sub(r'^TELÉFONO:\s*','',x,flags=re.I) for x in lines if x.upper().startswith('TELÉFONO:')), '')
        cutoff=header.get('period_end','')
        nums=re.search(re.escape(header.get('account',''))+r'\s+(\d{2}-\d{2}-\d{4})\s+([\d,.]+)\s+([\d,.]+)',first)
        interest_since=nums.group(2) if nums else ''
        average_monthly=nums.group(3) if nums else ''
        panels=[
          {'title':'Información de la oficina','rows':[{'label':'','value':office},{'label':'DIRECCIÓN:','value':address},{'label':'TELÉFONO:','value':phone},{'label':'','value':f"PERÍODO DESDE: {header['period_start']} HASTA: {header['period_end']}"}]},
          {'title':'Información de la cuenta','rows':[{'label':'Número de cuenta','value':header['account']},{'label':'Fecha de corte','value':cutoff},{'label':'Pagos de intereses desde','value':interest_since},{'label':'Saldo promedio mensual','value':average_monthly}]}
        ]
        words=doc[0].get_text('words')
        def count_at(needle):
            candidates=[(x,y) for x,y,_,_,w,*_ in words if w.upper().strip() in needle and y<310]
            if not candidates:return ''
            x,y=candidates[0]
            count_lo,count_hi=(220,270) if x<150 else (430,485)
            found=[w for cx,wy,_,_,w,*_ in words if count_lo<cx<count_hi and abs(wy-y)<2.2 and w.isdigit()]
            return found[0] if found else ''
        keys=['saldo anterior','total abonos','intereses recibidos','total cargos','iva','4 por mil','retenciones','saldo actual']
        labels={'saldo anterior':'SALDO CIERRE MES ANTERIOR','total abonos':'+ ABONOS','intereses recibidos':'+ INTERESES RECIBIDOS','total cargos':'- CARGOS','iva':'- IVA','4 por mil':'- 4 POR MIL','retenciones':'- RETENCIONES','saldo actual':'SALDO FINAL'}
        counts={'total abonos':count_at({'ABONOS'}),'intereses recibidos':count_at({'RECIBIDOS'}),'total cargos':count_at({'CARGOS'}),'iva':count_at({'IVA'}),'4 por mil':count_at({'MIL'})}
        rows=summary_rows(keys,labels,counts=counts)
        title=header.get('account_type') or 'Estado de cuenta';summary_title='Resumen de movimientos'
    return {'document_title':title,'summary_title':summary_title,'header_panels':panels,'summary_rows':rows}

def nequi(doc):
    full='\n'.join(p.get_text() for p in doc); lines=[s.strip() for s in full.splitlines() if s.strip()]; tx=[]
    for i,l in enumerate(lines):
        if DATE.fullmatch(l) and i+3<len(lines):
            desc=lines[i+1]; a=MONEY.search(lines[i+2]); b=MONEY.search(lines[i+3])
            if a and b and desc.lower()!='descripción':
                amount=num(a.group()); tx.append(dict(date=l,description=desc,branch='',document='',debit=abs(amount) if amount<0 else 0,credit=amount if amount>0 else 0,balance=num(b.group())))
    seen=set(); tx=[t for t in tx if not ((k:=(t['date'],t['description'],t['debit'],t['credit'],t['balance'])) in seen or seen.add(k))]
    # Coordinate-based summary: values are aligned with each label even though PDF text order differs.
    p=doc[0]; vals=money_words(p,190,245,325,400)+money_words(p,475,550,325,400)
    sm=summary_coords(p,vals,{'saldo anterior':{'anterior'},'total abonos':{'abonos'},'total cargos':{'cargos'},'saldo actual':{'actual'},'saldo promedio':{'promedio'},'cuentas por cobrar':{'cobrar'},'intereses pagados':{'pagados'},'retefuente':{'retefuente'}},xlo=50,xhi=360,ylo=325,yhi=405)
    return tx,sm

def bancolombia(doc):
    tx=[]
    for page_index,page in enumerate(doc):
        # First page has a large header; continuation pages begin the table much higher.
        min_y=375 if page_index==0 else 175
        rows={}
        for x,y,_,_,s,*_ in page.get_text('words'):
            if y<min_y or y>755: continue
            rows.setdefault(round(y),[]).append((x,s))
        for y,ws in sorted(rows.items()):
            ws=sorted(ws); date=next((s for x,s in ws if x<65 and re.fullmatch(r'\d{1,2}/\d{1,2}',s)),None)
            if not date: continue
            desc=' '.join(s for x,s in ws if 75<x<265 and not MONEY.fullmatch(s))
            vals=[(x,s) for x,s in ws if 430<x<600 and MONEY.fullmatch(s)]
            if not desc or len(vals)<2: continue
            amount=num(vals[0][1]); balance=num(vals[-1][1])
            tx.append(dict(date=date,description=desc,branch='',document='',debit=abs(amount) if amount<0 else 0,credit=amount if amount>0 else 0,balance=balance))
    p=doc[0]; vals=money_words(p,200,290,300,370)+money_words(p,520,575,300,370)
    sm=summary_coords(p,vals,{'saldo anterior':{'anterior'},'total abonos':{'abonos'},'total cargos':{'cargos'},'saldo actual':{'actual'},'saldo promedio':{'promedio'},'cuentas por cobrar':{'cobrar'},'intereses pagados':{'pagados'},'retefuente':{'retefuente'}},xlo=35,xhi=420,ylo=300,yhi=370)
    return tx,sm

def bbva(doc):
    tx=[]
    for page_index,page in enumerate(doc):
        words=page.get_text('words'); min_y=320 if page_index==0 else 160
        date_words=[w for w in words if min_y<=w[1]<=750 and 65<=w[0]<=130 and DATE.fullmatch(w[4])]
        for dw in date_words:
            y=dw[1]; row=[w for w in words if abs(w[1]-y)<1.8]
            desc=' '.join(w[4] for w in sorted(row,key=lambda w:w[0]) if 170<=w[0]<390 and not DATE.fullmatch(w[4]))
            # BBVA has independent Débito and Crédito columns. Their horizontal
            # positions are authoritative; deriving a movement from balance
            # deltas can misclassify reversals and other bank adjustments.
            vals=[w for w in row if 390<w[0]<530 and MONEY.fullmatch(w[4])]
            balvals=[w for w in row if w[0]>=530 and MONEY.fullmatch(w[4])]
            docno=next((w[4] for w in row if w[0]<65 and re.fullmatch(r'\d{4,}',w[4])), '')
            if not desc or not vals or not balvals: continue
            debit=sum(abs(num(w[4])) for w in vals if w[0]<460)
            credit=sum(abs(num(w[4])) for w in vals if w[0]>=460)
            tx.append(dict(date=dw[4],description=desc.strip(),branch='',document=docno,debit=debit,credit=credit,balance=num(balvals[-1][4])))
    p=doc[0]; vals=money_words(p,285,340,265,305)+money_words(p,520,565,265,305)
    sm=summary_coords(p,vals,{'saldo anterior':{'anterior'},'total abonos':{'abonos'},'total cargos':{'cargos'},'saldo actual':{'final'},'intereses recibidos':{'recibidos'},'iva':{'iva'},'4 por mil':{'mil'},'retenciones':{'retenciones'}},xlo=35,xhi=400,ylo=265,yhi=310)
    return tx,sm

PARSERS={'bancolombia':bancolombia,'nequi':nequi,'bbva':bbva}



