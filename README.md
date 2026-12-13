# Avança’t

**Saber avui com estaràs demà.** Un diari breu que ajuda a conèixer els propis patrons, anticipar un dia més difícil i fer visible el cost ocult de la malaltia. Projecte de la **BitsXLaMarató 2026**.

> [!IMPORTANT]
> Prototip amb dades fictícies. El model de previsió s’ha ajustat amb **dades sintètiques i no està validat clínicament**. No fa diagnòstics, no recomana tractaments ni substitueix l’equip sanitari.

**[Descarrega l’app](https://github.com/Adrifib/avancat/releases/latest/download/avancat.apk)** · **[Presentació](docs/presentacio/presentacio.html)** (descarrega el fitxer i obre’l al navegador; passa amb les fletxes)

![Avança’t](docs/img/1-portada.png)

## Índex

- [El problema](#el-problema)
- [L’app del pacient](#lapp-del-pacient)
- [La web de l’equip sanitari](#la-web-de-lequip-sanitari)
- [El model de previsió](#el-model-de-previsió)
- [Privacitat](#privacitat)
- [Arquitectura](#arquitectura)
- [Instal·lació](#installació)
- [Com hem treballat](#com-hem-treballat)
- [Límits i pròxims passos](#límits-i-pròxims-passos)

## El problema

Amb una malaltia com l’esclerosi múltiple costa saber com estaràs demà. I mentre s’espera una ajuda o un reconeixement, es paguen despeses, es perden ingressos i la família hi dedica hores que ningú no compta. Avança’t vol fer visibles totes dues coses i portar aquesta informació a la consulta.

El registre s’adapta a **vuit malalties**: esclerosi múltiple, Alzheimer, Parkinson, ELA, Huntington, distròfia muscular de Duchenne, miastènia gravis i atròfia muscular espinal.

## L’app del pacient

### El teu dia, en un minut

- Registre diari curt, amb els símptomes preferits de cada persona.
- **Veu en català:** el botó «Explica com et trobes» transcriu amb Whisper al mateix servidor, hi reconeix els símptomes amb regles i demana confirmació abans de desar. L’àudio no es desa. Dins del formulari hi ha també un dictat opcional que fa servir el reconeixement del navegador o del mòbil.
- Previsió de les pròximes 24 h, amb el nivell d’evidència i els factors que hi pesen.
- Episodis i brots, amb signes d’alarma.
- Tendència, ratxa i historial.

![Diari i informes](docs/img/2-diari.png)

### El cost ocult

- Despeses, ajudes sol·licitades amb les fases del tràmit i cobraments.
- Ingressos perduts i hores de cura de la família.
- Justificants en PDF o imatge.

![Cost ocult](docs/img/3-cost.png)

### Comunitat i equip sanitari

- Canals de conversa, amb un canal d’informació on només publiquen professionals verificats.
- Xat directe, peticions de medicació i informes compartits, sempre amb el permís del pacient.

![Comunitat, contacte i perfil](docs/img/4-suport.png)

### Per mantenir l’hàbit

Jocs curts diaris amb puntuacions, ratxa, recordatoris (al navegador) i un widget del pop a la pantalla d’inici d’Android.

## La web de l’equip sanitari

Els professionals tenen la seva pròpia web a **`/pro/`**. Per provar-la, prem el botó de demo de la pantalla d’accés.

**Resum del dia:** pacients actius, missatges nous, informes per llegir i peticions pendents.

![Resum del professional](docs/img/5-metge-resum.png)

**Seguiment de cada pacient:** xat, preferència de contacte i peticions de medicació.

![Fitxa del pacient](docs/img/6-metge-pacient.png)

**Informes per a la consulta:** un informe setmanal de continuïtat i un informe de cada brot, en PDF.

![Informes](docs/img/7-metge-informes.png)

**Fòrum:** informació publicada per personal sanitari verificat.

![Fòrum](docs/img/8-metge-forum.png)

## El model de previsió

Prediu si la persona **confirmarà un empitjorament en les pròximes 24 hores**. És una regressió logística escrita en Python, ajustada amb un generador sintètic i adaptada després a les confirmacions de cada persona.

| Mètrica (dades sintètiques, llavor 2026) | Valor |
| --- | --- |
| Brier del model, tal com se serveix | 0,1369 |
| Brier de la freqüència base (més baix és millor) | 0,2396 |
| AUROC servit | 0,89 |

Aquestes xifres **no diuen res sobre pacients reals**: el generador etiqueta els dies amb les mateixes característiques que fa servir el model. Més detall a [`docs/model.md`](docs/model.md) i l’evidència consultada a [`docs/evidence.md`](docs/evidence.md).

```sh
python -X utf8 -m backend.forecast.evaluate --json
```

## Privacitat

- El consentiment de salut i el del temps estan desactivats en crear el compte.
- Cada persona pot exportar les seves dades o esborrar-les.
- Els professionals només veuen els informes si el pacient ho permet, i els informes no porten el nom ni el DNI.
- La previsió consulta el temps a Open-Meteo amb coordenades aproximades, si s’ha autoritzat.

## Arquitectura

```mermaid
flowchart LR
    App["App Android<br/>(Capacitor)"] --> PWA
    PWA["PWA pacient<br/>React + TypeScript"] --> API
    Pro["Web professional<br/>/pro/"] --> API
    API["API FastAPI"] --> DB[("SQLite")]
    API --> Whisper["Whisper<br/>veu en català"]
    API --> Model["Model de previsió"]
    API --> PDF["Informes PDF"]
```

```
backend/
  core/         comptes, registre diari, episodis
  forecast/     model de previsió i avaluació
  costs/        cost ocult
  reports/      informes mèdics en PDF
  community/    fòrum, relacions i web professional
  assistant/    veu i reconeixement de símptomes
  reminders/    recordatoris
frontend/       PWA, web professional i projecte Android
tests/          proves del servidor
docs/           contracte de l’API, model i evidència
```

## Instal·lació

### Amb Docker (recomanat)

```sh
git clone https://github.com/Adrifib/avancat.git
cd avancat
docker build -t avancat --build-arg WHISPER_MODEL= .
docker run -p 8000:8000 -e DEMA_SECURE_COOKIES=0 -v avancat-data:/data avancat
```

Obre <http://localhost:8000> i prem **«Prova la demo»**. La web de professionals és a <http://localhost:8000/pro/>.

Aquesta ordre construeix sense veu, que és més ràpid. Per activar-la, treu `--build-arg WHISPER_MODEL=` (el model ocupa uns quants GB) o fes servir `--build-arg WHISPER_MODEL=small`, més lleuger.

### Sense Docker

Cal Python 3.11+ i Node 22.12+.

```sh
pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
python -m uvicorn backend.app:app --port 8000
```

### App Android

Descarrega l’APK de [**Releases**](https://github.com/Adrifib/avancat/releases/latest), obre’l al mòbil i permet la instal·lació d’aplicacions d’origen desconegut. En fer servir el micròfon, accepta el permís.

L’app carrega la web des d’un servidor. L’APK publicada apunta al servidor de la demo de la marató, així que **només funciona mentre aquell servidor estigui encès**. Per compilar-la amb el teu (cal HTTPS):

```sh
cd frontend
npm ci && npm run build
DEMA_APP_URL=https://el-teu-servidor npx cap sync android
cd android && ./gradlew assembleDebug
```

### Proves

```sh
python -m pytest tests                      # servidor
npm --prefix frontend run test:e2e          # recorregut al navegador, amb el servidor en marxa
```

## Com hem treballat

- Més de 250 commits entre l’11 i el 13 de desembre de 2026.
- Branques curtes que s’integren a `main`.
- Agents d’IA com a part de l’equip (els commits signats com a *Claude* o *Agents IA*), amb revisió i proves abans d’integrar.

| Branca | Què hi ha |
| --- | --- |
| `main` | El producte integrat |
| `recerca-evidencia` | Articles i evidència consultada |
| `estetica` | Acabat visual |
| `arreglos-finales` | Revisió final |
| `canvi-de-nom` | De «Demà, millor» a «Avança’t» |
| `integracio-final` | Unió de l’últim bloc de canvis |
| `cost-ocult-fitxer` | Ajust del selector de justificants |
| `fix-microfon` | Permís del micròfon a Android |

Aquest repositori és una còpia pública de l’original: l’historial s’ha netejat de fitxers interns i dades personals.

## Límits i pròxims passos

- Validar el model amb pacients i professionals.
- Acabar de provar el micròfon, el botó enrere i els PDF en diversos mòbils Android.
- Recordatoris també dins de l’app Android.
- Desplegament estable amb còpies de seguretat i revisió de seguretat abans de fer servir dades reals.

## Equip

[@laia-beyloc](https://github.com/laia-beyloc) · [@Adrifib](https://github.com/Adrifib) · [@GuillemVallejos](https://github.com/GuillemVallejos) · [@agonzalez153](https://github.com/agonzalez153)
