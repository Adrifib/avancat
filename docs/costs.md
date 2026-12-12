# Cost ocult — càlculs i escenari demo

Mòdul: `backend/costs` (API) i `frontend/src/features/costs` (pestanya «Cost ocult»).
Contracte: `docs/contracts.md`, secció Costes. Tots els imports són **cèntims enters EUR**;
el frontend converteix el text de l'usuari a cèntims sense coma flotant (`money.ts`).

## Entitats

| Entitat | Camps | Regles |
|---|---|---|
| Expense | `date, category, amount_cents, description, status, aid_ids` | `paid` no pot ser futura; `planned` sí (fins a 5 anys). Import enter > 0 i ≤ 100.000.000. `aid_ids` només amb ajudes pròpies (si no, 404). |
| Aid | `type, applied_on, status, resolved_on, expected_cents, description` | `applied_on` no futura. `pending` ⇒ `resolved_on = null`. Altres estats ⇒ `applied_on ≤ resolved_on ≤ avui`. |
| Payment | `date, amount_cents, expense_id, aid_id` | Cobrament **efectiu**: data no futura, almenys un vincle. Despesa `paid`, cobrament ≥ data de despesa i suma de cobraments ≤ import (cobraments parcials). Ajuda `approved` i cobrament ≥ resolució. Si té tots dos vincles, la despesa ha d'estar vinculada a l'ajuda. |

Conflictes amb dades existents tornen 409: eliminar una despesa o ajuda amb cobraments, passar a
`planned` una despesa cobrada, rebaixar-ne l'import per sota del cobrat, moure-la després d'un
cobrament, desvincular una ajuda que paga la despesa, o deixar de marcar com a aprovada una ajuda
cobrada. Errors de format o dates incoherents tornen 422. Recursos d'un altre compte tornen 404.
Els missatges són textos fixos en català i no reprodueixen dades enviades.

Persistència: `cost_expenses`, `cost_aids`, `cost_expense_aids`, `cost_payments`, totes amb
`user_id → users(id) ON DELETE CASCADE` i claus foranes compostes `(user_id, id)`, de manera que
SQLite mateix impedeix vincles entre comptes. Les escriptures prenen `BEGIN IMMEDIATE` abans de
validar (p. ex. la suma de cobraments) i no fan commit: el fa la dependència `db()` del nucli.

## Extensió compatible: alta idempotent de cobraments

`POST /payments` accepta la capçalera opcional **`Idempotency-Key`**: un token opac d'1 a 128
caràcters ASCII visibles (`0x21–0x7E`), sense espais. Distingeix majúscules. Sense capçalera
l'alta es comporta exactament com abans. El cos, la resposta `Payment`, `PUT` i `DELETE` no
canvien.

Model: `create_payment(conn, user_id, payload, today, *, idempotency_key=None) -> dict`.

| Cas | Resultat |
|---|---|
| Clau amb format invàlid (buida, espais, > 128, no ASCII) | 422, missatge fix sense eco |
| Clau nova | Valida i crea el cobrament; desa la clau a la mateixa transacció |
| Mateixa clau i mateixa sol·licitud canònica | 200 amb el `Payment` **original**, sense crear-ne cap altre ni revalidar el saldo. També si després el cobrament s'ha editat o eliminat |
| Mateixa clau amb una altra sol·licitud vàlida de format | 409 |
| Mateixa clau en un altre compte | Independent: és una clau nova per a aquell compte |
| Una altra clau amb les mateixes dades | Un segon cobrament real (legítim) |

Ordre dins la transacció: (1) validar el format de la clau, (2) `BEGIN IMMEDIATE` amb el
`lock()` existent, (3) calcular la sol·licitud canònica només amb validacions de format
(`date`, `amount_cents`, `expense_id`, `aid_id`; identificadors en minúscules, buit = `null`,
altres claus ignorades), (4) consultar `(user_id, clau)`, (5) si no hi és, aplicar les regles de
negoci, inserir el cobrament i la clau. Un intent rebutjat (409/422 de negoci) no reserva la clau,
perquè no s'insereix res i `db()` fa rollback.

Persistència: taula nova `cost_payment_keys(user_id, idempotency_key, request, response,
created_at)` amb clau primària `(user_id, idempotency_key)` i `user_id → users(id) ON DELETE
CASCADE`. Es crea amb `CREATE TABLE IF NOT EXISTS` des de `schema(conn)`, per tant les bases
prèvies la reben en arrencar sense migració. No té clau forana cap a `cost_payments`: la resposta
original es conserva. No forma part de `export_data` (dades tècniques, no registres de l'usuari)
i s'elimina en esborrar el compte.

Frontend (`Costs.tsx`): cada alta lògica de cobrament genera una clau (`crypto.randomUUID`). Si
l'enviament falla i es torna a enviar amb els mateixos quatre camps, es reutilitza la clau; si
algun camp canvia, se'n genera una de nova. La clau es descarta en completar l'alta o en
cancel·lar el formulari (també en desmuntar-lo). Les edicions no n'envien. Tots els formularis
ignoren un segon `submit` mentre n'hi ha un en curs.

## Resum `GET /costs/summary[?as_of=YYYY-MM-DD]`

`as_of` (data de referència) per defecte és el `today` local de la sessió; es pot fixar a una data
passada (mai futura) per veure el cost tal com era aleshores. Internament `summarize(conn, user_id, as_of)`.

1. **Despeses comptades**: `status = paid` i `date ≤ as_of`. Les previstes no compten enlloc.
2. **Cobraments comptats**: `date ≤ as_of`.
3. `gross_cents` = suma de despeses comptades. `reimbursements_cents` = cobraments vinculats a
   aquestes despeses. `net_cents = gross − reimbursements`.
4. `unallocated_aid_cents` = cobraments sense despesa (només ajuda). **No** redueixen el net: es
   mostren a part.
5. `by_category` i `by_month` (`YYYY-MM`) = import brut de despeses comptades; només claus no nul·les.

### Per ajuda (`by_aid`)

Ajudes amb `applied_on ≤ as_of`. Una resolució posterior a `as_of` es tracta com si encara no
s'hagués produït.

- `first_payment_on` = primer cobrament vinculat a l'ajuda (≤ `as_of`).
- **Tall (`cutoff`, inclusiu)**: `first_payment_on`; si no n'hi ha i l'ajuda és `denied`/`withdrawn`,
  `resolved_on`; si no, `as_of`. Una ajuda aprovada però sense cobrar continua en espera.
- `days_to_resolution = resolved_on − applied_on`, `days_to_first_payment = first_payment_on − applied_on`
  (diferenciats: resoldre no és cobrar). `elapsed_days = cutoff − applied_on`.
- Despeses en espera: vinculades explícitament i `applied_on ≤ date ≤ cutoff`.
- `historical_net_cents` = Σ (import − cobraments de la despesa amb data ≤ **tall**).
- `current_net_cents` = Σ (import − cobraments de la despesa amb data ≤ **as_of**).

### Vista global (`waiting`)

Unió de les despeses en espera de qualsevol ajuda: **cada despesa compta una sola vegada** encara
que esperi diverses ajudes solapades. Per al saldo històric s'aplica a cada despesa el **darrer tall**
de les esperes on entra. `current_net_cents` usa `as_of`.

Conseqüència: si una despesa espera una ajuda denegada (tall passat) i una altra pendent (tall avui),
un reemborsament posterior a la denegació sí es descompta en l'històric global, però no en la fila de
l'ajuda denegada.

## Escenari demo (`seed_demo(conn, user_id, today)`)

Dates relatives a `today`. No fa commit i és idempotent (no fa res si el compte ja té despeses).

| Registre | Data | Import | Vincles |
|---|---|---|---|
| Ajuda A, discapacitat, pendent | −90 | — | |
| Ajuda B, dependència, pendent | −50 | — | |
| Ajuda C, prestació transport, aprovada (resolta −70) | −120 | previst 15.000 | |
| Fisioteràpia (pagada) | −40 | **30.000** | A, B |
| Taxis hospital de dia (pagada) | −28 | 8.000 | A |
| Barres i seient de dutxa (pagada) | −12 | 12.000 | A, B |
| Assistència a domicili (prevista) | +20 | 25.000 | A — exclosa |
| Cobrament de C sense despesa | −45 | 15.000 | C |

Resultat inicial: `gross = net = waiting.gross = waiting.historical = waiting.current = 50.000`
(500 EUR). La suma per ajuda és 92.000 (A 50.000 + B 42.000): la unió evita el doble recompte.
`unallocated_aid_cents = 15.000`. Ajuda A: 90 dies d'espera comptats a `today` (totes les despeses
pagades són posteriors a la sol·licitud, de manera que el canvi de 75 a 90 dies no altera cap import).
Ajuda C: 50 dies fins a la resolució i 75 fins al primer cobrament.

Prova base: un cobrament de **10.000** a la despesa de 30.000 amb data `today` i sense ajuda:

| Consulta | net | waiting.historical | waiting.current |
|---|---|---|---|
| `as_of = today − 1` (tall anterior al cobrament) | 50.000 | 50.000 | 50.000 |
| `as_of = today` (el tall inclou el dia del cobrament) | 40.000 | 40.000 | 40.000 |

## Proves (`tests/test_costs.py`)

- Càlcul en SQLite en memòria amb data fixa: escenari demo 500 → 400, tall històric conservat amb
  ajuda denegada, tall inclusiu del primer cobrament, cobraments parcials i sobrepagament, despeses
  previstes, cobraments sense despesa, dates incoherents, despeses fora de l'espera, propietat,
  exportació i cascada en esborrar l'usuari (inclosa `cost_payment_keys`).
- Idempotència i seed (`CostIdempotencyTests`, SQLite en fitxer, sense nucli): reintent amb la
  mateixa clau → mateix `Payment`, un sol reemborsament i saldo 40.000 també en reobrir la base;
  segona clau → 30.000; mateixa clau amb altres dades → 409; repetició resolta abans del control de
  saldo i després d'editar/eliminar; intent rebutjat no reserva la clau; aïllament per compte; altes
  sense clau; claus invàlides → 422; base prèvia sense la taula; ajuda A a −90 dies amb seed doble i
  totals 50.000 / 15.000 / 50.000 → 40.000.
- HTTP amb l'app completa: demo i `as_of`, CRUD, forma de les entitats, error sense eco, aïllament
  entre dos comptes, 403 en revocar salut, persistència en reobrir la base i capçalera
  `Idempotency-Key`. `create_app` s'importa dins d'aquestes proves: si `backend.core` o
  `backend.forecast` encara no hi són, es marquen com a omeses (pendents d'integració).

`backend.costs.router` es carrega en el primer accés (`__getattr__` del paquet), de manera que
`model`, `seed` i `summary` s'importen sense `backend.core`. `backend/app.py` hi accedeix igual
que abans.

## Interfície (frontend)

`Costs.tsx` exporta `default function Costs()` sense props i usa `api<T>()` de `frontend/src/api.ts`.
Mostra el cost en espera actual, l'històric, totals, desglossaments amb valor textual, esperes per
ajuda (resolució vs. primer cobrament) i llistes amb formularis d'alta, edició i eliminació amb
confirmació. Selector «Data de referència» per a la vista històrica. Controls de 44 px mínim,
focus visible i errors en `role="alert"`.

Estats de càrrega i error: la primera càrrega mostra «Carregant els costos…» (`role="status"`); un
error (xarxa, 401, 403, 500) mostra el missatge en català i **Torna-ho a provar**. Si ja hi havia
dades, es mantenen visibles amb l'avís a sobre. Només s'aplica la resposta de la darrera càrrega
(canviar la data de referència ràpidament no pot deixar el resum d'un tall anterior). En acabar una
alta, edició o eliminació es recarrega el tall vigent en aquell moment, no el que hi havia quan es va
enviar. El rètol («ara» o «a DD/MM/AAAA») segueix `summary.as_of`, és a dir, les dades mostrades; si
la càrrega del tall triat falla, un avís indica a quina data corresponen les xifres. Una data de
referència buida, d'avui, futura o anterior a 2000-01-01 torna a la vista d'avui (l'API
retornaria 422).
Amplada mínima: els camps i les llistes no desborden a 390 px encara que les opcions del selector
siguin llargues.

`data-testid` estables per a l'E2E: `costs-waiting-current` (valor destacat «Cost ocult en espera»,
500,00 € → 400,00 € a la demo), `costs-net-total` (targeta «Cost net total») i `costs-retry`. La
resta es pot seleccionar pel text català: pestanya **Cobraments**, botó **Afegeix un cobrament**,
camps **Import rebut (€)** i **Despesa que reemborsa**, botó **Desa**. `Intl.NumberFormat("ca-ES")`
separa l'import i «€» amb un espai no separable: normalitza ` ` abans de comparar text.

## Arrencada, demo i lliurament

Ordres d'arrencada i proves: `README.md` («Demà, millor — arrencada i lliurament»). Recorregut de
2–3 minuts: `docs/demo.md` (pas «Cost ocult»: 500 → 400 EUR i tall històric d'ahir).

## Ampliació: càrrega de cures, ingressos perduts, fases del tràmit i tiquets (des. 2026)

Objectiu del repte: quantificar no només la despesa, sinó també la **càrrega econòmica i de cures** que
assumeixen la persona i la família mentre esperen el reconeixement de la discapacitat o la dependència.
Extensió compatible: només s'hi afegeixen camps, taules i rutes; els existents no canvien.

| Canvi | Detall |
|---|---|
| Despeses | Camps nous `title` (nom, ≤ 80) i `has_receipt` (només lectura). `description` admet fins a 500 caràcters. |
| Tiquet | `PUT /expenses/{id}/receipt` amb `{"data": "<base64>"}` (JPEG/PNG/WebP detectat pels bytes, ≤ 3 MB). `GET` retorna la imatge (`no-store`, `nosniff`), `DELETE` la treu. S'esborra en cascada amb la despesa i el compte. El frontend redueix la foto a 1600 px JPEG abans d'enviar-la. |
| Ajudes | Fites opcionals `assessed_on` (valoració), `pia_on` (només dependència aprovada, ≥ resolució) i `outcome` (p. ex. «45 %», «Grau II»). |
| Justificants | Cada ingrés perdut admet un justificant (nòmina, comunicat de baixa, carta de l'empresa): `PUT/GET/DELETE /income-losses/{id}/document`, mateix format que el tiquet. `IncomeLoss` afegeix `has_document` i `document_kind` (`image`/`pdf`). Els tiquets de despesa també accepten PDF (`receipt_kind`). Límit 5 MB; les respostes porten `Content-Security-Policy: sandbox`. Les bases amb la taula de tiquets antiga (només imatges) es migren en arrencar. El seed adjunta una factura i una nòmina fictícies en PDF. |
| Hores de cura | `/care-logs` (CRUD): `date, minutes (1–1440), carer, task (personal/home/accompany/admin/supervision/other), description`. |
| Ingressos perduts | `/income-losses` (CRUD): `date, amount_cents, reason (sick_leave/reduced_hours/unpaid_leave/job_loss/early_retirement/other), person (patient/carer), description`. |
| Resum | `by_aid[]` afegeix `type, legal_days, overdue_days, care_minutes, income_loss_cents`. Nous blocs `care`, `income_loss` i `burden` (`waiting_cents` = despesa neta en espera + ingressos perduts en espera + hores de cura en espera valorades). Cada registre compta una vegada encara que caigui dins de dues esperes. |

Referències: termini de dependència 90 dies (Llei 4/2026); discapacitat 180 dies com a referència (el
Decret llei 7/2026 permet reforçar expedients de més de 6 mesos; no hi ha termini legal fix). Les hores de cura
es valoren a 9,55 €/h (salari mínim per hora del treball a la llar, RD 126/2026). Espera real a Catalunya:
495 dies de mitjana per al grau de discapacitat (des. 2026) i uns 270 dies per a la dependència.

La pestanya mostra les fases de cada tràmit, la barra d'espera respecte al termini, «Què pots fer ara», una guia
dels tràmits (discapacitat, dependència i què fer si l'espera s'allarga) i un resum descarregable en CSV per portar
a serveis socials. El seed demo manté els 500 € en espera (i 400 € després del reemborsament del guió).
