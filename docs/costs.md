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
| Ajuda A, discapacitat, pendent | −75 | — | |
| Ajuda B, dependència, pendent | −50 | — | |
| Ajuda C, prestació transport, aprovada (resolta −70) | −120 | previst 15.000 | |
| Fisioteràpia (pagada) | −40 | **30.000** | A, B |
| Taxis hospital de dia (pagada) | −28 | 8.000 | A |
| Barres i seient de dutxa (pagada) | −12 | 12.000 | A, B |
| Assistència a domicili (prevista) | +20 | 25.000 | A — exclosa |
| Cobrament de C sense despesa | −45 | 15.000 | C |

Resultat inicial: `gross = net = waiting.gross = waiting.historical = waiting.current = 50.000`
(500 EUR). La suma per ajuda és 92.000 (A 50.000 + B 42.000): la unió evita el doble recompte.
`unallocated_aid_cents = 15.000`. Ajuda C: 50 dies fins a la resolució i 75 fins al primer cobrament.

Prova base: un cobrament de **10.000** a la despesa de 30.000 amb data `today` i sense ajuda:

| Consulta | net | waiting.historical | waiting.current |
|---|---|---|---|
| `as_of = today − 1` (tall anterior al cobrament) | 50.000 | 50.000 | 50.000 |
| `as_of = today` (el tall inclou el dia del cobrament) | 40.000 | 40.000 | 40.000 |

## Proves (`tests/test_costs.py`)

- Càlcul en SQLite en memòria amb data fixa: escenari demo 500 → 400, tall històric conservat amb
  ajuda denegada, tall inclusiu del primer cobrament, cobraments parcials i sobrepagament, despeses
  previstes, cobraments sense despesa, dates incoherents, despeses fora de l'espera, propietat,
  exportació i cascada en esborrar l'usuari.
- HTTP amb l'app completa: demo i `as_of`, CRUD, forma de les entitats, error sense eco, aïllament
  entre dos comptes, 403 en revocar salut i persistència en reobrir la base.

## Interfície (frontend)

`Costs.tsx` exporta `default function Costs()` sense props i usa `api<T>()` de `frontend/src/api.ts`.
Mostra el cost en espera actual, l'històric, totals, desglossaments amb valor textual, esperes per
ajuda (resolució vs. primer cobrament) i llistes amb formularis d'alta, edició i eliminació amb
confirmació. Selector «Data de referència» per a la vista històrica. Controls de 44 px mínim,
focus visible i errors en `role="alert"`.
