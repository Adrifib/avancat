# Avança’t

**Saber avui com estaràs demà.** Un diari breu que t’ajuda a conèixer els teus patrons, anticipar un dia més difícil i fer visible el cost ocult de la malaltia. Projecte de la **BitsXLaMarató 2026**.

> Prototip amb dades fictícies. El model de previsió s’ha entrenat amb **dades sintètiques i no està validat clínicament**. No fa diagnòstics ni substitueix l’equip sanitari.

![Portada](docs/img/1-portada.png)

## Què fa

- **Registre diari** en un minut, també explicant com et trobes amb la veu (català, sense serveis externs).
- **Previsió** orientativa d’un empitjorament en les pròximes 24 h.
- **Cost ocult:** despeses, ingressos perduts i hores de cura.
- **Informes** en PDF per a l’equip sanitari, amb permís explícit.
- **Comunitat**, contacte amb professionals i un **panell web** propi per a ells.
- **Jocs, ratxa, recordatoris** i un widget per a Android.

![Diari i informes](docs/img/2-diari.png)
![Cost ocult](docs/img/3-cost.png)
![Comunitat, contacte i perfil](docs/img/4-suport.png)

### Web per a professionals (`/pro/`)

![Accés de professionals](docs/img/pro-acces.png)
![Panell professional](docs/img/pro-panell.png)

## Instal·lació

### Amb Docker (recomanat)

```sh
git clone https://github.com/Adrifib/avancat.git
cd avancat
docker build -t avancat --build-arg WHISPER_MODEL= .
docker run -p 8000:8000 -e DEMA_SECURE_COOKIES=0 -v avancat-data:/data avancat
```

Obre <http://localhost:8000> i prem **«Prova la demo»**. La web de professionals és a <http://localhost:8000/pro/>.

Per activar l’assistent de veu, treu `--build-arg WHISPER_MODEL=` (el model ocupa uns quants GB). Amb `--build-arg WHISPER_MODEL=small` és més lleuger.

### Sense Docker

Cal Python 3.11+ i Node 22.12+.

```sh
pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
python -m uvicorn backend.app:app --port 8000
```

### App Android

Descarrega l’APK de [**Releases**](https://github.com/Adrifib/avancat/releases/latest), obre’l al mòbil i permet la instal·lació d’aplicacions d’origen desconegut.

L’app carrega la web des d’un servidor. L’APK publicada apunta al servidor de la demo de la marató, així que **només funciona mentre aquell servidor estigui encès**. Per fer-la servir amb el teu (cal HTTPS):

```sh
cd frontend
npm ci && npm run build
DEMA_APP_URL=https://el-teu-servidor npx cap sync android
cd android && ./gradlew assembleDebug
```

## Com està fet

| Part | Tecnologia |
| --- | --- |
| Web i app | React, TypeScript, Vite, PWA, Capacitor (Android) |
| Servidor | Python, FastAPI, SQLite |
| Veu | Whisper (faster-whisper) al mateix servidor |
| Proves | pytest i Playwright |

```
backend/    API, previsió, costos, informes, comunitat, assistent de veu
frontend/   PWA, web de professionals i projecte Android
tests/      proves del servidor
docs/       contracte de l’API, model i evidència
```

## Com hem treballat

Treball en branques curtes que s’integren a `main`, amb l’ajuda d’agents d’IA (els commits signats com a *Claude* o *Agents IA*). Aquest repositori és una còpia pública de l’original: l’historial s’ha netejat de fitxers interns i dades personals.

Algunes branques: `arreglos-finales`, `estetica`, `integracio-final`, `canvi-de-nom`, `cost-ocult-fitxer`, `fix-microfon` i `recerca-evidencia`.

## Equip

[@laia-beyloc](https://github.com/laia-beyloc) · [@Adrifib](https://github.com/Adrifib) · [@GuillemVallejos](https://github.com/GuillemVallejos) · [@agonzalez153](https://github.com/agonzalez153)
