from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Request
from fastapi.responses import HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from pathlib import Path
import hmac
import base64
import hashlib
import json
import re
import secrets
import time
import os
import pymupdf
import psycopg2
from pydantic import BaseModel
from . import database
from .accounting_import import parse_chart_xlsx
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
    if request.url.path not in {'/auth/register', '/auth/login'}:
        user_id = request.headers.get('x-fynconta-user-id', '')
        if not user_id.isdigit() or int(user_id) < 1:
            return Response('Inicio de sesión requerido', status_code=401)
        request.state.user_id = int(user_id)
    return await call_next(request)


def _session_secret():
    return os.getenv('FYNCONTA_SESSION_SECRET') or os.getenv('FYNCONTA_BACKEND_TOKEN') or ''


def _issue_session(user_id: int, email: str):
    secret = _session_secret()
    if not secret:
        raise HTTPException(503, 'Autenticación no configurada')
    payload = base64.urlsafe_b64encode(json.dumps({'sub': user_id, 'email': email, 'exp': int(time.time()) + 7 * 86400}, separators=(',', ':')).encode()).decode().rstrip('=')
    signature = base64.urlsafe_b64encode(hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest()).decode().rstrip('=')
    return payload + '.' + signature


def _password_hash(password: str):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac('sha256', password.encode(), salt, 310_000)
    return 'pbkdf2_sha256$310000$' + base64.urlsafe_b64encode(salt).decode() + '$' + base64.urlsafe_b64encode(digest).decode()


def _password_valid(password: str, stored: str):
    try:
        kind, iterations, salt, expected = stored.split('$')
        actual = hashlib.pbkdf2_hmac('sha256', password.encode(), base64.urlsafe_b64decode(salt), int(iterations))
        return kind == 'pbkdf2_sha256' and hmac.compare_digest(base64.urlsafe_b64encode(actual).decode(), expected)
    except (ValueError, TypeError):
        return False


class AuthPayload(BaseModel):
    email: str
    password: str


@app.post('/auth/register')
def register(payload: AuthPayload):
    email = payload.email.strip().lower()
    if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
        raise HTTPException(422, 'Ingresa un correo válido')
    if len(payload.password) < 10 or len(payload.password) > 128:
        raise HTTPException(422, 'La contraseña debe tener entre 10 y 128 caracteres')
    try:
        user_id, saved_email = database.create_user(email, _password_hash(payload.password))
    except psycopg2.errors.UniqueViolation:
        raise HTTPException(409, 'Ya existe una cuenta con este correo') from None
    return {'token': _issue_session(user_id, saved_email), 'user': {'id': user_id, 'email': saved_email}}


@app.post('/auth/login')
def login(payload: AuthPayload):
    user = database.get_user_by_email(payload.email.strip().lower())
    if not user or not _password_valid(payload.password, user['password_hash']):
        raise HTTPException(401, 'Correo o contraseña incorrectos')
    return {'token': _issue_session(user['id'], user['email']), 'user': {'id': user['id'], 'email': user['email']}}

class ManualMatchPayload(BaseModel):
    bank_movement_id:int
    ledger_entry_id:int

class ChartAccountPayload(BaseModel):
    code: str
    name: str
    category_code: str | None = None
    nature: str | None = None
    treasury: str | None = None
    tax_flag: bool = False
    retention_certificate: str | None = None

class ChartAccountUpdatePayload(BaseModel):
    name: str
    category_code: str | None = None
    nature: str | None = None
    treasury: str | None = None
    tax_flag: bool = False
    retention_certificate: str | None = None
    active: bool = True

class ThirdPartyPayload(BaseModel):
    identification_type: str
    identification_number: str
    legal_name: str
    role: str = 'other'
    is_generic: bool = False

class BankAccountConfigPayload(BaseModel):
    account_number: str
    bank_name: str
    bank_account_code: str
    bank_third_party_id: int | None = None

class PostingRulePayload(BaseModel):
    account_number: str
    phrase: str
    flow: str
    document_type: str
    counterpart_account_code: str
    third_party_strategy: str
    auto_post: bool = False
    priority: int = 100

class PostingRuleTogglePayload(BaseModel):
    active: bool
    auto_post: bool

app.mount('/static',StaticFiles(directory=ROOT/'static'),name='static')
@app.get('/',response_class=HTMLResponse)
def home(): return (ROOT/'static'/'index.html').read_text(encoding='utf-8')
@app.post('/upload')
async def upload(request: Request, file:UploadFile=File(...), bank:str=Form(...)):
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
            persistence=database.save_statement(owner_id=request.state.user_id,bank=bank,filename=file.filename,pdf_bytes=data,pages=len(doc),transactions=tx,summary=summary,header=header,presentation=presentation,verification=verification)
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

@app.get('/accounting/config')
def get_accounting_config(request: Request):
    try: return database.accounting_config(request.state.user_id)
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo cargar la configuración contable: '+str(e).splitlines()[0][:160])

@app.post('/accounting/accounts')
def create_chart_account(payload: ChartAccountPayload, request: Request):
    if not payload.code.strip() or not payload.name.strip(): raise HTTPException(422,'Código y nombre son obligatorios')
    if payload.nature not in {None,'DB','CR'}: raise HTTPException(422,'La naturaleza debe ser DB o CR')
    if payload.treasury not in {None,'C','P'}: raise HTTPException(422,'Tesorería debe ser C o P')
    try: database.save_chart_account(request.state.user_id,payload.code,payload.name,payload.category_code,payload.nature,payload.treasury,payload.tax_flag,payload.retention_certificate); return {'status':'saved'}
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo guardar la cuenta: '+str(e).splitlines()[0][:160])

@app.put('/accounting/accounts/{account_code}')
def update_chart_account(account_code: str, payload: ChartAccountUpdatePayload, request: Request):
    if not payload.name.strip(): raise HTTPException(422,'El nombre es obligatorio')
    if payload.nature not in {None,'DB','CR'}: raise HTTPException(422,'La naturaleza debe ser DB o CR')
    if payload.treasury not in {None,'C','P'}: raise HTTPException(422,'Tesorería debe ser C o P')
    try:
        database.update_chart_account(request.state.user_id,account_code,name=payload.name,category_code=payload.category_code,nature=payload.nature,treasury=payload.treasury,tax_flag=payload.tax_flag,retention_certificate=payload.retention_certificate,active=payload.active)
        return {'status':'saved','code':account_code}
    except ValueError as e: raise HTTPException(404,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo editar la cuenta: '+str(e).splitlines()[0][:160])

@app.post('/accounting/accounts/import')
async def import_chart(request: Request, file: UploadFile = File(...)):
    filename = (file.filename or '').lower()
    if not filename.endswith('.xlsx'): raise HTTPException(400,'Selecciona un archivo .xlsx')
    content = await file.read()
    if len(content) > 15 * 1024 * 1024: raise HTTPException(413,'El Excel supera 15 MB')
    try:
        rows = parse_chart_xlsx(content)
        result = database.import_chart_accounts(request.state.user_id,rows)
        return {'status':'imported',**result}
    except ValueError as e: raise HTTPException(422,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo importar el PUC: '+str(e).splitlines()[0][:160])

@app.post('/accounting/third-parties')
def create_third_party(payload: ThirdPartyPayload, request: Request):
    if payload.role not in {'bank','supplier','customer','other'}: raise HTTPException(422,'Tipo de tercero inválido')
    if not payload.identification_number.strip() or not payload.legal_name.strip(): raise HTTPException(422,'Identificación y razón social son obligatorias')
    try: database.save_third_party(request.state.user_id,payload.identification_type,payload.identification_number,payload.legal_name,payload.role,payload.is_generic); return {'status':'saved'}
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo guardar el tercero: '+str(e).splitlines()[0][:160])

@app.post('/accounting/bank-accounts')
def configure_bank_account(payload: BankAccountConfigPayload, request: Request):
    try:
        database.save_bank_account_config(request.state.user_id,payload.account_number,payload.bank_name,payload.bank_account_code,payload.bank_third_party_id)
        return {'status':'saved'}
    except ValueError as e: raise HTTPException(409,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo configurar la cuenta bancaria: '+str(e).splitlines()[0][:160])

@app.post('/accounting/rules')
def create_posting_rule(payload: PostingRulePayload, request: Request):
    if payload.flow not in {'debit','credit'} or payload.document_type not in {'CE','CI'}: raise HTTPException(422,'Flujo o comprobante inválido')
    if payload.third_party_strategy not in {'bank','nit_or_preliminary','generic_supplier','generic_customer'}: raise HTTPException(422,'Regla de tercero inválida')
    if not payload.phrase.strip(): raise HTTPException(422,'Define una frase de la glosa para activar la regla')
    try:
        database.save_posting_rule(request.state.user_id,payload.account_number,payload.phrase,payload.flow,payload.document_type,payload.counterpart_account_code,payload.third_party_strategy,payload.auto_post,payload.priority)
        return {'status':'saved'}
    except ValueError as e: raise HTTPException(409,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo guardar la regla: '+str(e).splitlines()[0][:160])

@app.post('/accounting/rules/{rule_id}/toggle')
def toggle_accounting_rule(rule_id: int, payload: PostingRuleTogglePayload, request: Request):
    try: database.toggle_posting_rule(request.state.user_id,rule_id,payload.active,payload.auto_post); return {'status':'saved'}
    except ValueError as e: raise HTTPException(404,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo actualizar la regla: '+str(e).splitlines()[0][:160])

@app.get('/accounting/documents')
def get_accounting_documents(request: Request):
    try: return {'documents':database.accounting_documents(request.state.user_id)}
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudieron consultar los comprobantes: '+str(e).splitlines()[0][:160])

@app.post('/accounting/proposals/{proposal_id}/post')
def post_accounting_proposal(proposal_id: int, request: Request):
    try:
        posted = database.post_adjustment(request.state.user_id,proposal_id)
        if posted.get('status') == 'posted' and posted.get('statement_id'):
            refreshed = database.reconcile_statement(posted['statement_id'],request.state.user_id)
            return {'posting':posted,'reconciliation':refreshed}
        return {'posting':posted}
    except ValueError as e: raise HTTPException(409,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo contabilizar el ajuste: '+str(e).splitlines()[0][:160])

@app.post('/accounting/statements/{statement_id}/post-pending')
def post_pending_accounting_proposals(statement_id: int, request: Request):
    try:
        posting = database.post_pending_adjustments(request.state.user_id,statement_id)
        return {'posting':posting}
    except ValueError as e: raise HTTPException(409,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudieron generar los asientos: '+str(e).splitlines()[0][:160])

@app.post('/statements/{statement_id}/reconcile-all')
def reconcile_all_statement_movements(statement_id: int, request: Request):
    try: result=database.reconcile_all_movements(request.state.user_id,statement_id)
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudieron marcar los movimientos: '+str(e).splitlines()[0][:160])
    if result is None: raise HTTPException(404,'Extracto no encontrado')
    return result

@app.get('/statements')
def statements(request: Request):
    try: return {'statements':database.list_statements(request.state.user_id)}
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo consultar PostgreSQL: '+str(e).splitlines()[0][:180])

@app.get('/statements/{statement_id}')
def statement(statement_id:int, request: Request):
    try: item=database.get_statement(statement_id, request.state.user_id)
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo consultar PostgreSQL: '+str(e).splitlines()[0][:180])
    if item is None: raise HTTPException(404,'Extracto no encontrado')
    return {'statement_id':item['id'],'bank':item['bank'],'filename':item['source_filename'],'pages':item['page_count'],'count':item['movement_count'],'transactions':item['transactions'],'summary':item['summary'],'header':item['header'],'presentation':item['presentation'],'verification':item['verification'],'persistence':{'status':'saved','statement_id':item['id']}}

@app.post('/ledger/import')
async def import_ledger(request: Request,file:UploadFile=File(...),account_number:str=Form(...),opening_balance:str=Form(''),closing_balance:str=Form(''),period_year:int|None=Form(None)):
    if not file.filename.lower().endswith('.csv'): raise HTTPException(400,'Selecciona un archivo CSV con los movimientos contables')
    content=await file.read()
    if len(content)>25*1024*1024: raise HTTPException(413,'El CSV supera 25 MB')
    if not account_number.strip(): raise HTTPException(400,'Indica el mismo número de cuenta que aparece en el extracto')
    try:
        if period_year is not None and not 2000 <= period_year <= 2100:
            raise ValueError("El año del período no es válido")
        rows=parse_ledger_csv(content, year_hint=period_year)
        opening=float(parse_amount(opening_balance)) if opening_balance.strip() else None
        closing=float(parse_amount(closing_balance)) if closing_balance.strip() else None
        result=database.save_ledger_import(owner_id=request.state.user_id,filename=file.filename,file_bytes=content,account_number=account_number.strip(),opening_balance=opening,closing_balance=closing,rows=rows)
        return {'status':'imported',**result}
    except ValueError as e: raise HTTPException(422,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo guardar la importación: '+str(e).splitlines()[0][:180])

@app.post('/statements/{statement_id}/reconcile')
def run_reconciliation(statement_id:int,request: Request,date_tolerance_days:int=3):
    try: result=database.reconcile_statement(statement_id,request.state.user_id,date_tolerance_days)
    except ValueError as e: raise HTTPException(409,str(e))
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo conciliar: '+str(e).splitlines()[0][:180])
    if result is None: raise HTTPException(404,'Extracto no encontrado')
    return result

@app.post('/reconciliations/{reconciliation_id}/match')
def manual_match(reconciliation_id:int,payload:ManualMatchPayload,request: Request):
    try:
        statement_id=database.add_manual_match(reconciliation_id,payload.bank_movement_id,payload.ledger_entry_id,request.state.user_id)
        result=database.reconcile_statement(statement_id,request.state.user_id)
    except ValueError as e: raise HTTPException(409,str(e))
    except psycopg2.errors.UniqueViolation: raise HTTPException(409,'Uno de esos movimientos ya está conciliado')
    except (psycopg2.Error,RuntimeError,OSError) as e: raise HTTPException(503,'No se pudo guardar el cruce manual: '+str(e).splitlines()[0][:180])
    return result
