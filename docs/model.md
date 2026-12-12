# Modelo de predicción — Demà, millor

> **Estimació experimental — model simulat, no validat clínicament.**
> El modelo es un prototipo. No diagnostica, no recomienda tratamiento y no ha sido evaluado con
> datos de pacientes. Todas las cifras de este documento proceden de datos **sintéticos**.

Código: `backend/forecast/` (`features.py`, `model.py`, `service.py`, `weather.py`, `generator.py`,
`evaluate.py`). Versión del modelo: `dema-logit-synth-1`.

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
| AUROC | 0,8137 |
| Cobertura | 553/600 ventanas |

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
  puede tardar en reflejar la realidad de la persona.
- **Clima:** la ubicación es aproximada y la previsión puede faltar o ser antigua; la calor/frío se
  ponderan con una sensibilidad declarada, no medida.
- **Ausencias:** los datos que faltan se imputan como neutros al puntuar; una puntuación con muchos
  `missing_inputs` es menos informativa.
- **Sin causalidad ni recomendaciones:** los factores indican qué entradas pesaron más en la
  puntuación, no por qué empeoraría una persona, y no sustituyen la consulta médica.
- **Prototipo:** una sola instancia SQLite, sin auditoría de seguridad ni garantías de
  disponibilidad.
