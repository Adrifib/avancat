# Assistent de registre per veu i text

Entrega de la tasca `assistent-01`. El puesto `claude-adri` no la va recollir i la va fer el fil cloud de Claude. Totes les proves fan servir només text fictici.

## Què fa

A **Avui**, dins del registre (`CheckinForm`), el botó «Explica-ho amb paraules o amb la veu» obre l’assistent. Funciona així:

1. **Entrada.** Escrius com et trobes, o el dictes en català (`ca-ES`) o en castellà (`es-ES`). El dictat només comença quan prems «Dicta». Es pot aturar («Atura») o descartar («Descarta el dictat»).
2. **Extracció local** (`features/assistant/extract.ts`):
   - Funciona amb regles, sense xarxa, sense model i sense guardar res.
   - Divideix el text en frases i clàusules, i entén la negació dins de cada clàusula: «No tinc dolor» dona 0, i «ni» també compta.
   - Reconeix sinònims en català i en castellà, i la intensitat: «una mica» és Lleu, «bastant» és Moderat i «molt» és Intens.
   - Entén la qualitat del son, l’activitat, l’estat d’ànim, la febre i els canvis de medicació.
   - Distingeix el present del passat: el que passava «ahir» no s’aplica.
3. **Normalització pel catàleg.** Només proposa camps del catàleg real que ha retornat `/catalog`, amb valors de `optionsFor`.
4. **Revisió.**
   - Cada proposta es mostra amb el fragment de text d’on surt i es pot canviar o marcar com «No ho apliquis».
   - Si el text no diu la intensitat, o en dona dues versions, la proposta queda a «Tria un valor» i no s’aplica fins que l’esculls.
   - Si un camp ja tenia valor, ho avisa («Ara al registre: …, el substituirà»), de manera que mai sobreescriu res sense dir-ho.
   - El que no correspon a cap camp (un mareig, una valoració general) apareix com a nota i no s’afegeix.
5. **Confirmació.** «Aplica N camps al registre» posa al formulari només els valors triats, a sobre dels que ja hi havia. **No desa res.** Només ho fa la persona, amb «Desar el registre», que fa servir el mateix `PUT /daily/{date}`. Per això el predictor llegeix el mateix registre.

L’assistent no fa servir cap esquema ni cap endpoint nous, no entrena res i no guarda cap transcripció. El text només viu a l’estat del component fins que l’apliques o el cancel·les.

## Accessibilitat

- **Focus.** En obrir l’assistent, el focus va al títol. En aplicar, cancel·lar o prémer Escape, torna al botó que l’ha obert. Escape no tanca el full de Diari que el conté.
- **Controls.** Tots tenen nom accessible.
- **Avisos.** L’estat del dictat s’anuncia amb `aria-live`, i els errors amb `role=alert`.
- **Pantalla.** A 390×844 no hi ha desplaçament horitzontal.

## Veu: rutes i privacitat

| Opció | Idiomes ca/es | Local | Cost | Dependències | Estat aquí |
|---|---|---|---|---|---|
| Web Speech API amb reconeixement al dispositiu (`processLocally`, `SpeechRecognition.available()`) | segons el paquet d’idioma instal·lat | **Sí**, si el navegador el declara disponible | 0 | cap | **Implementat**: es fa servir si `available()` torna `"available"` |
| Web Speech API clàssica (`webkitSpeechRecognition`) | sí | No garantit: Chrome pot enviar l’àudio a un servei extern | 0 | cap | Implementat **només després d’una confirmació explícita** («només dades fictícies») |
| Reconeixement natiu d’Android (`SpeechRecognizer`, preferència fora de línia) | depèn del dispositiu | Pot ser-ho | 0 | client natiu | Pendent: l’app Android (Capacitor) carrega la PWA i no l’implementa |
| Model obert local (p. ex. Whisper amb whisper.cpp o transformers.js; Vosk) | Whisper és multilingüe; cal verificar que Vosk tingui model en català | Sí | 0 | model de desenes a centenars de MB | No implementat: pes i latència excessius per a la PWA de la demo |
| Proveïdor extern de transcripció | sí | No | de pagament | clau d’API | Descartat: enviaria dades de salut fora |

**Ordre de prioritat:**
1. Dictat al dispositiu.
2. Dictat del navegador amb confirmació explícita.
3. Text, que sempre funciona. També es pot fer servir el micròfon del teclat del mòbil.

Si es denega el permís del micròfon, el navegador no admet dictat, falla la connexió, no se sent res o l’idioma no està disponible, apareix un missatge en català i el text ja escrit es conserva.

**Fonts primàries:**
- MDN, [`SpeechRecognition.available()`](https://developer.mozilla.org/docs/Web/API/SpeechRecognition/available_static)
- MDN, [`processLocally`](https://developer.mozilla.org/docs/Web/API/SpeechRecognition/processLocally)
- MDN, [Using the Web Speech API](https://developer.mozilla.org/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API)
- Chromium, [Intent to Ship: On-device Web Speech API](https://groups.google.com/a/chromium.org/g/blink-dev/c/VNOok2dbmHM/m/TQpe9shjCgAJ)

## Proves

```sh
# Unitàries (extracció i adaptador de veu amb un motor fals). Des de l'arrel:
node --experimental-strip-types --test frontend/tests/assistant/*.test.mjs
# Navegador a 390×844 (backend en marxa amb una BD temporal, com a l'E2E principal):
node frontend/tests/assistant/assistant-e2e.mjs
```

### Proves executades

Executades al contenidor Linux, Chrome for Testing 158 en mode headless i Node 22.

- **Unitàries: 20/20.**
  - Les set frases acordades donen exactament els valors esperats:

| Frase | Proposta |
|---|---|
| «Avui estic molt cansada, he dormit malament, em costa concentrar-me i noto una mica de formigueig a les mans. No tinc dolor.» | fatiga 3, son 1, concentració *per triar*, sensibilitat 1, dolor 0 |
| «Avui estic molt cansada i he dormit fatal.» | fatiga 3, son 0 |
| «No tinc dolor, però em costa caminar.» | dolor 0, mobilitat *per triar* |
| «Ahir tenia mareig, però avui em trobo bé.» | cap camp; dues notes: passat i valoració general |
| «Tengo bastante estrés y un poco de visión borrosa.» | estrès 2, visió 1 |
| «He dormido bien, aunque sigo teniendo mucha fatiga.» | son 2, fatiga 3 |
| «No tengo hormigueo ni dolor.» | sensibilitat 0, dolor 0 |

  - A més, cobreixen:
    - text sense intensitat;
    - dues versions del mateix camp;
    - intensitats contradictòries;
    - el temps al llarg de la frase;
    - un catàleg restringit;
    - que no es dedueix cap diagnòstic ni cap empitjorament;
    - el patch dispers;
    - el motor de veu: no disponible, al dispositiu, remot, permís denegat, text final i provisional, cancel·lació i codis d’error.
- **Navegador: 7/7** (`assistant-e2e.mjs`).
  - Obrir l’assistent mou el focus.
  - Revisar i aplicar no fan cap PUT.
  - «Desar el registre» fa un sol `PUT /daily/{date}`, i després `/daily`, Diari i `/predictions` el reflecteixen.
  - Cancel·lar i Escape no canvien res.
  - Sense suport de veu es pot escriure igualment.
  - Amb el micròfon denegat surt el missatge i el text es conserva.
  - El dictat simulat en castellà dona estrès 2 i visió 1.
- **Latència de l’extracció:** uns 0,03 ms per frase a Node 22, mitjana de 5.000 execucions.

### Comprovat només llegint el codi, sense executar

- Que Chrome faci servir de debò el dispositiu quan `available()` torna `"available"`.

### No observat

Cap dispositiu ni idioma real.
- No s’ha provat el dictat amb micròfon real ni en **Android Chrome**: aquí no hi havia cap dispositiu. Queda **pendent**. Cal registrar el dispositiu, la versió de Chrome, si `available()` torna `"available"` per a `ca-ES` i `es-ES`, i el resultat de dir les set frases fictícies.
- El Chromium headless d’aquest entorn no té paquets d’idioma al dispositiu, i la seva variant *headless shell* es va tancar en consultar `available()` en obrir el panell. Per això la consulta ara només es fa quan la persona prem «Dicta».

## Limitacions

- **Regles, no model.** Una frase que no fa servir les paraules de la llista no es reconeix, però no s’inventa res: en el pitjor cas no hi ha proposta, o la proposta queda per triar.
- **Dates.** No interpreta dates concretes («dilluns»). Si el registre no és d’avui, l’assistent avisa que el text s’aplicarà a aquell dia.
- **Flutter.** `extract.ts` no té dependències. Les regles es poden portar a Dart quan existeixi el client.
