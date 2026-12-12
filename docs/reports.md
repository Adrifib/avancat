# Informes mèdics i marcat de brots

## Què fa
- **Informe setmanal de continuïtat** (PDF): una per cada setmana tancada (dilluns–diumenge) amb registres. Inclou resum, taula de valors diaris dels símptomes amb mitjana i comparació amb la setmana anterior, episodis i factors de context.
- **Informe de crisi** (PDF): un per cada episodi marcat com a brot (`reported_type = "relapse"`) o amb `crisis_signs`. Inclou l'episodi, l'evolució de 10 dies abans i els 4 primers de la crisi (mitjana dels 7 dies previs i basal de 4 setmanes) i consideracions (febre/infecció → descartar pseudobrot; calor → Uhthoff).
- Es generen quan es consulten (`backend/reports/store.ensure`). Si l'episodi canvia, l'informe de crisi s'actualitza i torna a quedar pendent de llegir; si deixa de ser brot, desapareix.
- El PDF el genera `backend/reports/pdf.py` sense dependències (Helvetica, WinAnsi). Mai inclou l'àlies, el nom ni el DNI/NIE: només el nom d'usuari públic.

## Episodis
`EpisodeInput.crisis_signs`: llista opcional de `vision_loss, double_vision, hearing_loss, speech, balance, numbness, limb_weakness, facial, bladder, cognitive, other`. Ometre-la en un PUT la conserva; `null` o `[]` l'esborra. Un episodi amb brot o signes compta sempre per suggerir «empitjorament» a les finestres de predicció que el cobreixen (`forecast.service._qualifying_episodes`).

## API (`/api/v1`)
| Ruta | Qui | Resposta |
|---|---|---|
| `GET /reports` | pacient amb permís de salut | `{reports: ReportSummary[], shared_with: string[]}` (més recent primer) |
| `GET /reports/{id}/pdf` | pacient | PDF |
| `GET /pro/patients/{relation}/reports` | professional verificat de la relació | `{reports: (ReportSummary & {read_at})[], unread}`; 403 `{code}` si no es pot |
| `GET /pro/patients/{relation}/reports/{id}/pdf` | ídem | PDF; el marca com a llegit |
| `POST /pro/patients/{relation}/reports/{id}/read` | ídem | 204 |

Codis 403: `relation_inactive`, `reports_not_shared` (el pacient no ha activat «Informes» als permisos de la relació), `health_consent_revoked`.
`RelationDetail.reports = {available, shared, reason, total?, unread?}` (total i no llegits només al costat professional).

## Demo
La demo del pacient porta 4 setmanes de diari i una crisi fictícia (fa 10 dies, visió i formigueig) i comparteix informes amb `serra_neurologia`. A la demo professional, `marina_demo` té 5 setmanes de diari i una crisi.
