# Modelo de predicción — Demà, millor

> **Estimació experimental — model simulat, no validat clínicament.**
> El modelo es un prototipo. No diagnostica, no recomienda tratamiento y no ha sido evaluado con
> datos de pacientes. Todas las cifras de este documento proceden de datos **sintéticos**.

Código: `backend/forecast/` (`features.py`, `model.py`, `service.py`, `weather.py`, `generator.py`,
`evaluate.py`). Versión del modelo: `dema-logit-synth-2` (la `-1` servía el prior sin calibrar; ver §4.1).

## 1. Objetivo autodeclarado

La etiqueta que se predice es la respuesta que la propia persona da al cerrarse una ventana: «¿has
notado un empeoramiento?» (`worsening` = sí / no, `PUT /api/v1/outcomes/{id}`).

- Es una **autodeclaración**: no hay validación clínica, ni criterio de recaída, ni revisión médica.
- Un episodio registrado puede **sugerir** que se confirme una ventana (`episode_suggested`), pero
  nunca la etiqueta por sí solo. Solo cuentan las respuestas explícitas.
- La salida es una puntuación 0–100 (`score`) sin interpretación clínica, hasta tres factores
  («qué ha pesado más») y un indicador de suficiencia de datos. Sin datos suficientes `score` es
  `null` y la interfaz debe mostrar «sense estimació»: ausencia de estimación no es 0.
- Todas las respuestas llevan el texto
  «Estimació experimental — model simulat, no validat clínicament».

## 2. Ventanas y snapshots de primera emisión

- Una ventana es un intervalo **semiabierto `[start_at, end_at)` de 24 h exactas**.
- Empieza en la primera emisión con datos suficientes posterior al cierre de la anterior. Las
  ventanas de una misma persona **nunca se solapan** (índice único por `(user_id, start_at)` y
  comprobación de solape en `service._window_for`). Una emisión anterior a una ventana existente
  no crea nada.
- Al crearse, la ventana guarda un **snapshot** del vector de características de su **primera
  emisión** (`forecast_windows.features`). Ese snapshot no se modifica nunca; es lo que se usa para
  entrenar.
- Emisiones posteriores dentro de la misma ventana generan **revisiones** (nuevas filas en
  `forecast_predictions`) solo si cambian los datos, el modelo, el clima o la **cobertura**; si no,
  se devuelve la última. La revisión puede mostrarse al usuario, pero no sustituye al snapshot.
- Las características usan solo datos **disponibles en el instante de emisión**: una entrada del
  diario cuenta si su fecha local no es posterior y tanto `created_at` como `updated_at` son
  anteriores o iguales a la emisión. Una entrada editada después se excluye de esa emisión. La
  disponibilidad se evalúa con la precisión real del instante (el diario guarda microsegundos);
  los instantes persistidos de ventanas y predicciones se truncan al segundo.
- Una ventana se puede etiquetar únicamente cuando `as_of >= end_at` (antes: `409`). Las ventanas
  cerradas sin respuesta quedan pendientes 14 días. La respuesta se puede repetir (idempotente),
  corregir o retirar (`null`).

## 3. Características y suficiencia

Doce características centradas en la referencia personal (0 = «com sempre») y escaladas a
aproximadamente [-1, 1]: fatiga, tendencia de fatiga, sueño, estrés, ánimo, otros síntomas,
actividad, infección/fiebre, calor, frío, cambio de temperatura y empeoramiento reciente.

- **Referencia personal:** valor de línea base del perfil; si falta, media de los últimos 28 días
  (mínimo 3 valores); si no, un valor por defecto.
- **Ausente ≠ cero.** Un valor `0` es un dato real. Un valor ausente (`null`) se imputa como neutro
  solo al puntuar y se declara en `missing_inputs`. «Com sempre» (`usual`) cuenta como línea base.
- **Suficiencia:** `insufficient` si hay menos de 3 entradas en los últimos 7 días o ninguna de hoy
  o ayer (sin puntuación ni ventana); `preliminary` con menos de 5 etiquetas propias; `personal` con
  5 o más.

## 4. Modelo poblacional y ajuste personal

1. **Poblacional:** regresión logística en Python puro (Newton-Raphson con búsqueda lineal,
   regularización L2) ajustada con perfiles del **generador sintético**. No hay datos reales detrás.
   Es determinista: misma semilla, mismos pesos. Se declara `model_source: "synthetic_population"`.
2. **Prior personal:** pesos poblacionales con un desplazamiento del término independiente según la
   frecuencia previa declarada (`never` −0,6; `rare` −0,3; `monthly` 0; `weekly` +0,5; `unknown` 0).
3. **Ajuste personal:** con las etiquetas explícitas de la persona se minimiza
   `logloss + ½·Σ λⱼ (wⱼ − priorⱼ)²`, con λ mayor (2,0) en las características que en el modelo
   poblacional (1,0), de modo que unas pocas etiquetas no desplazan mucho los pesos. Se entrena
   con los **snapshots de primera emisión**, no con revisiones posteriores. `model_source` pasa a
   `personal_adjusted` con al menos una etiqueta.
4. Corregir o retirar una etiqueta recalcula el ajuste desde cero. La `revision` del modelo es un
   hash del conjunto de etiquetas, de modo que volver a un estado anterior reproduce su revisión.

### 4.1 Calibración sin evidencia personal

El prior sintético suma contribuciones lineales en logit. Cuando varias características se apartan a
la vez de la referencia (p. ej. una cuenta nueva con fatiga, estrés y empeoramiento reciente), la
suma puede dar probabilidades del 99 % sin una sola etiqueta propia, algo poco creíble para un
modelo simulado. Al **servir** la predicción (`model.calibrated_logit`) se aplica:

1. **Encogimiento hacia la frecuencia base:** el logit servido es `w₀ + s·Σ wⱼxⱼ`, con
   `s = 0,5 + 0,5·e` y `e = min(etiquetas, 5)/5`. Con 0 etiquetas las características pesan la mitad;
   con 5 o más, `s = 1`.
2. **Saturación suave:** con menos de 5 etiquetas el logit se acota entre `PRELIMINARY_BOUNDS`
   (1 % – 85 % con 0 etiquetas; los límites se relajan linealmente hasta 0,5 % – 99,5 % con `e = 1`) con
   una curva `tanh` de margen 1 logit: es la identidad por debajo de la rodilla, continua, estrictamente
   monótona y nunca alcanza el límite. Con 5 o más etiquetas no se aplica.
3. Las contribuciones de los factores se multiplican por `s`, de modo que siguen explicando la
   puntuación mostrada (la saturación final no se reparte entre factores).

Esto **no** cambia el ajuste poblacional ni el personal (`POPULATION_L2`, `PERSONAL_L2`): es una
decisión de calibración al servir, no un nuevo entrenamiento. Los límites y el factor `s` son
supuestos de diseño, no valores estimados con datos reales. `MODEL_VERSION` pasa a `-2` para que
las ventanas ya emitidas reciban una revisión con la calibración nueva.

## 5. Procedencia meteorológica

Cada bloque `weather` declara `source`, `provider`, `issued_at`, `valid_from` y `valid_to`.

| `source` | Significado |
| --- | --- |
| `forecast` | Previsión Open-Meteo obtenida ahora (`Open-Meteo (CC BY 4.0)`). |
| `cache` | Respuesta de Open-Meteo reutilizada (válida 1 h; si falla la red, hasta 12 h). |
| `synthetic` | Clima ficticio determinista (cuentas demo o `DEMA_WEATHER_MODE=synthetic`); sin red. |
| `missing` | Sin clima: todos los campos numéricos son `null` y `provider` es `null`. |
| `live` | Reservado: figura en `SOURCES` y en el tipo `Weather` del frontend, pero ningún camino lo emite hoy (la previsión recién obtenida se declara `forecast`). |

- Solo se consulta con **consentimiento climático** (`consents.weather`, independiente del de
  salud) y ubicación aproximada. Se envían únicamente coordenadas redondeadas a un decimal (~11 km)
  y nunca identificadores; timeout de 4 s; si falla, no bloquea la predicción.
- Sin consentimiento climático, o con salud activa pero **sin ubicación**, el resultado es
  `missing`. Esta comprobación se hace **antes de elegir la fuente**, así que también se aplica a
  las cuentas demo y a `DEMA_WEATHER_MODE=synthetic`: la fuente `synthetic` solo aparece con
  consentimiento climático y ubicación. `DEMA_WEATHER_MODE=off` (también `missing` o `none`) se
  evalúa **antes** de la rama sintética y fuerza `missing` en todas las cuentas, demo incluidas.
- Revocar el consentimiento climático borra la ubicación y la caché.
- `GET /api/v1/weather` exige consentimiento de **salud** (`require_health`): tras revocarlo
  devuelve `403`, igual que `/predictions`. `issue` y `day_weather` no hacen llamadas de red.

## 6. Reproducción

Evaluación sintética, determinista y sin red:

```
python -X utf8 -m backend.forecast.evaluate --json
python -m backend.forecast.evaluate            # informe de texto; seguro en CP1252
python -m unittest tests.test_forecast -v
```

- `--seed N` cambia la semilla (por defecto 2026). `--json` imprime UTF-8 y no se modifica; en
  consolas Windows con CP1252 conviene `-X utf8`. El informe de texto sustituye los caracteres no
  representables (p. ej. «→») en lugar de fallar.
- Diseño: 40 perfiles sintéticos × 60 días; partición **por perfil** (25 % para evaluación, sin
  perfiles compartidos entre entrenamiento y evaluación).
- Se comparan el Brier del modelo con el de la frecuencia base del entrenamiento, el AUROC y la
  cobertura (ventanas con datos suficientes sobre el total). Además hay una prueba de adaptación
  con dos perfiles sintéticos que se apartan del prior.

### Métricas sintéticas observadas (semilla 2026)

| Métrica | Valor |
| --- | --- |
| Brier del modelo | 0,1653 |
| Brier de la frecuencia base | 0,2246 |
| Brier preliminar (sin etiquetas propias, servido) | 0,1973 |
| AUROC | 0,8137 |
| AUROC preliminar | 0,8161 |
| Cobertura de evaluación | 553/600 = 0,9217 ventanas |

Brier del modelo, Brier de la frecuencia base y AUROC corresponden al modelo **sin calibrar**
(`evaluate.py` los calcula igual que antes: el ajuste poblacional no cambió). Las filas
«preliminar» (`brier_preliminary`, `auroc_preliminary`) miden el modelo tal como se sirve sin
etiquetas propias, con el prior encogido y acotado (§4.1). Valores observados por el coordinador en
la revisión `56ca324` (semilla 2026) con `python -m backend.forecast.evaluate --json`.

### Dos coberturas distintas

- **`coverage` de la respuesta** (`data_sufficiency.coverage`): fracción de los últimos 7 días con
  entrada de diario disponible en la emisión (`entradas recientes / 7`, redondeada a 2 decimales).
  Describe a una persona concreta y la interfaz la presenta como «dies amb registre (últims 7)».
- **`coverage` de `evaluate`**: ventanas sintéticas con datos suficientes sobre el total de
  ventanas de los perfiles de evaluación (553/600). Es una propiedad del experimento sintético y
  no se muestra en la aplicación.

No son comparables entre sí ni se derivan una de otra.

### Tramos de color del score

`Today.tsx` colorea el score con umbrales en 34 y 67 (`band`, `Today.tsx:17`). Son **solo de
presentación**: no tienen interpretación clínica ni equivalen a niveles de riesgo. Además, el score
preliminar está acotado a ≤ 85 % (§4.1), de modo que con pocas etiquetas el tramo más alto solo
puede alcanzarse dentro de ese tope y no indica mayor certeza.

Estas cifras miden cuánto recupera el modelo la señal **que el propio generador sintético
introdujo**; no son rendimiento esperado en personas reales. La prueba automática
(`tests/test_forecast.py`) comprueba que el Brier del modelo es menor que el de la frecuencia, que
el AUROC es mayor que 0,5 y que el ajuste personal reduce el Brier en los perfiles de prueba.

## 7. Limitaciones

- **Datos sintéticos:** no hay datos de pacientes ni validación clínica, interna o externa.
  Ninguna métrica anterior debe leerse como precisión real.
- **Etiqueta subjetiva:** la autodeclaración depende de la memoria y del criterio de cada persona y
  puede no coincidir con un episodio clínico.
- **Pocas etiquetas:** con menos de 5 el modelo es `preliminary`; el ajuste personal es suave y
  puede tardar en reflejar la realidad de la persona. Las puntuaciones preliminares están encogidas
  hacia la frecuencia base y acotadas (≤ 85 %, §4.1): un valor alto es una señal débil, no una certeza.
- **Clima:** la ubicación es aproximada y la previsión puede faltar o ser antigua; la calor/frío se
  ponderan con una sensibilidad declarada, no medida.
- **Ausencias:** los datos que faltan se imputan como neutros al puntuar; una puntuación con muchos
  `missing_inputs` es menos informativa.
- **Sin causalidad ni recomendaciones:** los factores indican qué entradas pesaron más en la
  puntuación, no por qué empeoraría una persona, y no sustituyen la consulta médica.
- **Prototipo:** una sola instancia SQLite, sin auditoría de seguridad ni garantías de
  disponibilidad.

## 8. Tipo de episodio y confianza (`dema-types-lit-1`)

Código: `backend/forecast/episode_types.py`; pruebas: `tests/test_episode_types.py`. Cuando hay
puntuación, cada predicción añade `confidence` (`{value, level}`) y `episode_types`: tres tipos
ordenados de más a menos probable, cada uno con `share` (probabilidad del tipo **si** hay
empeoramiento, suman ~100), `probability` (`score · share`, probabilidad del tipo en la ventana),
`confidence`, `confidence_level` y `diary_episodes`. Sin puntuación la lista está vacía.

| Tipo | Criterio de la literatura |
| --- | --- |
| `relapse` — Brot (recaiguda) | Síntomas neurológicos nuevos o que empeoran > 24 h sin fiebre ni infección ([PMC8780774](https://pmc.ncbi.nlm.nih.gov/articles/PMC8780774/)). |
| `pseudo` — Pseudobrot | Empeoramiento transitorio por fiebre/infección, calor (Uhthoff) o estrés ([PMC8780774](https://pmc.ncbi.nlm.nih.gov/articles/PMC8780774/), [PubMed 35963205](https://pubmed.ncbi.nlm.nih.gov/35963205/)). |
| `fatigue` — Fluctuació de fatiga | Variación diaria de la fatiga ligada a sueño, actividad, calor y estrés ([NICE NG220](https://www.nice.org.uk/guidance/ng220/chapter/Recommendations), [PMC5613039](https://pmc.ncbi.nlm.nih.gov/articles/PMC5613039/)). |

Softmax en tres capas:

1. **Prior de literatura:** proporciones de partida (brot 20 %, pseudobrot 30 %, fatiga 50 %) y
   pesos con la dirección que indica la literatura (p. ej. infección → pseudobrot y en contra de
   brot; síntomas neurológicos y empeoramiento reciente → brot). Los valores son **supuestos de
   diseño**, no estimados con datos de pacientes.
2. **Encuesta inicial:** diagnóstico (PPMS −2,5 y SPMS −0,7 en el logit de brot; por definición la
   forma primaria progresiva no cursa con brotes), sensibilidad al calor (pseudobrot) y frecuencia
   semanal de empeoramientos (fatiga).
3. **Diario:** los episodios del último año se clasifican con las reglas de la tabla (infección →
   pseudobrot; síntoma focal ≥ 24 h → brot, < 24 h → pseudobrot; fatiga/concentración/dolor →
   fatiga) y actualizan el prior como un Dirichlet con 4 pseudo-conteos.

**Confianza** (0–100; baja < 40 ≤ media < 70 ≤ alta): heurística declarada, no una probabilidad.
Global = `100·(0,35·cobertura + 0,35·min(etiquetas,5)/5 + 0,30·entradas presentes)`, acotada a
10–95. Por tipo = `0,6·global + 25·entradas clave presentes + 15·min(episodios del tipo,3)/3`.

La probabilidad de empeoramiento (§4) no cambia. El fingerprint de revisión incluye
`dema-types-lit-1` y los conteos del diario, de modo que un episodio nuevo genera una revisión.
