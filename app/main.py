from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.responses import HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from pathlib import Path
import hmac
import os
import pymupdf
import psycopg2
from pydantic import BaseModel
from . import database
from .ledger_import import parse_amount, parse_ledger_csv
from .parsers import PARSERS, metadata, statement_presentation

ROOT=Path(__file__).resolve().parent.parent
app=FastAPI(title='FynConta',version='1.0.0',description='Extracción local de extractos bancarios')

@app.middleware('http')
async def protect_backend(request, call_next):
    if request.url.path == '/health':
        return await call_next(request)
    expected = os.getenv('FYNCONTA_BACKEND_TOKEN')
    if expected:
        supplied = request.headers.get('authorization', '')
        if not hmac.compare_digest(supplied, f'Bearer {expected}'):
            return Response('Autenticación requerida', status_code=401)
    elif os.getenv('RENDER'):
        return Response('Backend authentication is not configured', status_code=503)
    return await call_next(request)

class ManualMatchPayload(BaseModel):
    bank_movement_id:int
    ledger_entry_id:int

app.mount('/static',StaticFiles(directory=ROOT/'static'),name='static')
@app.get('/',response_class=HTMLResponse)
def home(): return (ROOT/'static'/'index.html').read_text(encoding='utf-8')
@app.post('/upload')
async def upload(file:UploadFile=File(...), bank:str=Form(...)):
    if bank not in PARSERS: raise HTTPException(400,'Banco no válido')
    if not file.filename.lower().endswith('.pdf'): raise HTTPException(400,'Selecciona un archivo PDF')
    data=await file.read()
    if len(data)>25*1024*1024: raise HTTPException(413,'El archivo supera 25 MB')
    try:
        doc=pymupdf.open(stream=data,filetype='pdf')
        if doc.is_encrypted: raise ValueError('PDF protegido con contraseña')
        tx,summary=PARSERS[bank](doc)
        header=metadata(doc,bank)
        presentation=statement_presentation(doc,bank,header,summary)
        text=''.join(p.get_text() for p in doc)
        if not tx and len(text.strip())<100: raise ValueError('No se encontró texto seleccionable. Este PDF requiere OCR.')
        opening=summary.get('saldo anterior'); closing=summary.get('saldo actual')
        movement_net=round(sum(t.get('credit',0)-t.get('debit',0) for t in tx),2)
        expected_net=round(closing-opening,2) if opening is not None and closing is not None else None
        flow_difference=round(movement_net-expected_net,2) if expected_net is not None else None
        page_count=sum(bool(p.get_text().strip()) for p in doc)
        required_header={'bancolombia':['customer','account','account_type','period_start','period_end','branch'],'nequi':['customer','account','account_type','period_start','period_end'],'bbva':['customer','account','account_type','period_start','period_end','branch']}[bank]
        missing_header=[k for k in required_header if not header.get(k)]
        required_summary=['saldo anterior','total abonos','total cargos','saldo actual']
        summary_complete=all(k in summary for k in required_summary)
        chronological=tx[::-1] if bank=='nequi' else tx
        sequence_match=bool(chronological and opening is not None)
        previous=opening
        for movement in chronological:
            current=movement.get('balance')
            if current is None or previous is None:
                sequence_match=False
                break
            expected_balance=round(previous+movement.get('credit',0)-movement.get('debit',0),2)
            if abs(expected_balance-current)>0.02:
                sequence_match=False
                break
            previous=current
        ending_balance=chronological[-1].get('balance') if chronological else None
        ending_match=ending_balance is not None and closing is not None and abs(ending_balance-closing)<=0.02
        expected_count=None
        count_match=True
        if bank=='bbva':
            counts=[int(row['count']) for row in presentation['summary_rows'] if row.get('count','').isdigit()]
            expected_count=sum(counts) if counts else None
            count_match=expected_count is not None and expected_count==len(tx)
        totals_match=True
        if bank in {'bancolombia','nequi'}:
            debit_total=round(sum(t.get('debit',0) for t in tx),2)
            credit_total=round(sum(t.get('credit',0) for t in tx),2)
            totals_match=(abs(debit_total-summary.get('total cargos',float('inf')))<=0.02 and abs(credit_total-summary.get('total abonos',float('inf')))<=0.02)
        checks={'all_pages_have_text':page_count==len(doc),'header_complete':not missing_header,'summary_complete':summary_complete,'movement_count_complete':count_match,'movement_sequence_matches_balances':sequence_match,'movement_totals_match_statement':totals_match,'ending_balance_matches_statement':ending_match,'net_change_matches_statement':flow_difference is not None and abs(flow_difference)<=0.02}
        complete=bool(tx) and all(checks.values())
        verification={'status':'extraccion_completa' if complete else 'revisar_extraccion','complete':complete,'checks':checks,'movement_count':len(tx),'expected_movement_count':expected_count,'pages_with_text':page_count,'total_pages':len(doc),'summary_fields_found':len(summary),'summary_fields_expected':4,'missing_header_fields':missing_header,'ending_balance_extracted':ending_balance,'ending_balance_statement':closing,'net_change_difference':flow_difference}
        persistence={'status':'not_saved','reason':'No se pudo conectar con PostgreSQL.'}
        try:
            persistence=database.save_statement(bank=bank,filename=file.filename,pdf_bytes=data,pages=len(doc),transactions=tx,summary=summary,header=header,presentation=presentation,verification=verification)
            persistence={'status':'saved','detail':'Extracto guardado.' if not persistence['already_saved'] else 'Este mismo PDF ya estaba guardado.',**persistence}
        except (psycopg2.Error, RuntimeError, OSError) as db_error:
            persistence={'status':'not_saved','reason':str(db_error).splitlines()[0][:240]}
        accounting_reconciliation={'status':'pending_internal_ledger' if persistence['status']=='saved' else 'database_unavailable','reason':'Importa el CSV de movimientos contables de la misma cuenta para ejecutar los cruces por fecha, valor y referencia.' if persistence['status']=='saved' else 'El extracto se procesó, pero no quedó persistido; revisa la conexión PostgreSQL.'}
        if persistence.get('statement_id'):
            accounting_reconciliation['statement_id']=persistence['statement_id']
        return {'bank':bank,'filename':file.filename,'pages':len(doc),'transactions':tx,'summary':summary,'header':header,'presentation':presentation,'count':len(tx),'coverage':{'text_pages':page_count,'total_pages':len(doc),'status':'text' if len(text.strip()) else 'none'},'verification':verification,'persistence':persistence,'reconciliation':accounting_reconciliation}
    except HTTPException: raise
    except Exception as e: raise HTTPException(422,f'No se pudo procesar el PDF: {e}')
@app.get('/health')
def health(): return {'status':'ok'}

@app.get('/statements')
def statements():
    try: return {'statements':database.list_statements()}
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo consultar PostgreSQL: '+str(e).splitlines()[0][:180])

@app.get('/statements/{statement_id}')
def statement(statement_id:int):
    try: item=database.get_statement(statement_id)
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo consultar PostgreSQL: '+str(e).splitlines()[0][:180])
    if item is None: raise HTTPException(404,'Extracto no encontrado')
    return {'statement_id':item['id'],'bank':item['bank'],'filename':item['source_filename'],'pages':item['page_count'],'count':item['movement_count'],'transactions':item['transactions'],'summary':item['summary'],'header':item['header'],'presentation':item['presentation'],'verification':item['verification'],'persistence':{'status':'saved','statement_id':item['id']}}

@app.post('/ledger/import')
async def import_ledger(file:UploadFile=File(...),account_number:str=Form(...),opening_balance:str=Form(''),closing_balance:str=Form('')):
    if not file.filename.lower().endswith('.csv'): raise HTTPException(400,'Selecciona un archivo CSV con los movimientos contables')
    content=await file.read()
    if len(content)>25*1024*1024: raise HTTPException(413,'El CSV supera 25 MB')
    if not account_number.strip(): raise HTTPException(400,'Indica el mismo número de cuenta que aparece en el extracto')
    try:
        rows=parse_ledger_csv(content)
        opening=float(parse_amount(opening_balance)) if opening_balance.strip() else None
        closing=float(parse_amount(closing_balance)) if closing_balance.strip() else None
        result=database.save_ledger_import(filename=file.filename,file_bytes=content,account_number=account_number.strip(),opening_balance=opening,closing_balance=closing,rows=rows)
        return {'status':'imported',**result}
    except ValueError as e: raise HTTPException(422,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo guardar la importación: '+str(e).splitlines()[0][:180])

@app.post('/statements/{statement_id}/reconcile')
def run_reconciliation(statement_id:int,date_tolerance_days:int=3):
    try: result=database.reconcile_statement(statement_id,date_tolerance_days)
    except ValueError as e: raise HTTPException(409,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo conciliar: '+str(e).splitlines()[0][:180])
    if result is None: raise HTTPException(404,'Extracto no encontrado')
    return result

@app.post('/reconciliations/{reconciliation_id}/match')
def manual_match(reconciliation_id:int,payload:ManualMatchPayload):
    try:
        statement_id=database.add_manual_match(reconciliation_id,payload.bank_movement_id,payload.ledger_entry_id)
        result=database.reconcile_statement(statement_id)
    except ValueError as e: raise HTTPException(409,str(e))
    except psycopg2.errors.UniqueViolation: raise HTTPException(409,'Uno de esos movimientos ya está conciliado')
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo guardar el cruce manual: '+str(e).splitlines()[0][:180])
    return result
