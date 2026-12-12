# Modelo de predicción — Demà, millor

> **Estimació experimental — model simulat, no validat clínicament.**
> El modelo es un prototipo. No diagnostica, no clasifica episodios, no recomienda tratamiento y no
> ha sido evaluado con datos de pacientes. Todas las cifras de este documento proceden de datos
> **sintéticos** y ninguna constituye una garantía clínica.

Código: `backend/forecast/` (`features.py`, `model.py`, `service.py`, `episode_types.py`,
`weather.py`, `generator.py`, `evaluate.py`). Versiones: binario `dema-logit-synth-2`; desglose de
tipos `dema-types-sim-1` (sustituye a `dema-types-lit-1`, que derivaba tipos con reglas).

## 1. Evento predicho

El evento es que la persona **confirme un empeoramiento autodeclarado en las próximas 24 horas**.
La etiqueta es la respuesta explícita que da al cerrarse una ventana («¿has notado un
empeoramiento?», `PUT /api/v1/outcomes/{id}` con `true`, `false` o `null` para retirarla).

- Es una **autodeclaración**: no hay criterio clínico de recaída ni revisión profesional detrás.
- Un episodio registrado puede **sugerir** que se confirme una ventana (`episode_suggested`:
  episodio propio que se solapa y con intensidad o impacto ≥ 2), pero nunca la etiqueta. Tampoco lo
  hace un informe de tipo, aunque sea una valoración profesional comunicada.
- `current.score` es un entero 0–100 en **toda** respuesta autorizada de `GET /predictions`,
  también con historial vacío. Va acompañado de la suficiencia de datos (§3), hasta tres factores y
  el texto «Estimació experimental — model simulat, no validat clínicament».
- Las respuestas 401/403 y los errores de red no producen ninguna predicción.

## 2. Ventanas e instantáneas de primera emisión

- Una ventana es un intervalo **semiabierto `[start_at, end_at)` de 24 h exactas**.
- Empieza en la primera emisión **con datos suficientes** posterior al cierre de la anterior. Este
  umbral es el único que abre ventanas entrenables. Las ventanas de una persona **nunca se solapan**
  (índice único por `(user_id, start_at)` y comprobación en `service._window_for`). Una emisión
  anterior a una ventana existente no crea nada.
- Al crearse, la ventana guarda una **instantánea** del vector de características de su primera
  emisión (`forecast_windows.features`). No se modifica nunca y es lo que se usa para entrenar.
- Emisiones posteriores dentro de la ventana generan **revisiones** (`forecast_predictions`) solo si
  cambian datos, modelo, clima, cobertura, ámbito del desglose o recuentos de informes elegibles.
  Las instantáneas guardadas no se reescriben: las anteriores a esta versión conservan sus campos
  (p. ej. `confidence` o tipos inferidos) en la exportación, y un consumidor debe admitir `score`
  nulo al leer el historial. Solo `current` garantiza `score` numérico.
- Las características usan solo datos **disponibles en el instante de emisión**: una entrada del
  diario cuenta si su fecha local no es posterior y `created_at` y `updated_at` no son posteriores a
  la emisión. La disponibilidad se evalúa con la precisión real del instante (el diario guarda
  microsegundos); los instantes persistidos se truncan al segundo.
- Una ventana solo se confirma cuando `as_of >= end_at` (antes, `409`). Las cerradas sin respuesta
  quedan pendientes 14 días. La respuesta es idempotente, corregible y retirable (`null`).

## 3. Características y suficiencia

Doce características centradas en la referencia personal (0 = «com sempre») y escaladas a
aproximadamente [-1, 1]: fatiga, tendencia de fatiga, sueño, estrés, ánimo, otros síntomas,
actividad, infección/fiebre, calor, frío, cambio de temperatura y empeoramiento reciente.

- **Referencia personal:** línea base del perfil; si falta, media de los últimos 28 días (mínimo 3
  valores); si no, un valor por defecto.
- **Ausente ≠ cero.** Un `0` es un dato. Un `null` se imputa como neutro solo al puntuar y se declara
  en `missing_inputs`. «Com sempre» (`usual`) cuenta como línea base.
- **Suficiencia** (`data_sufficiency = {level, coverage, label_count}`):

| `level` | Condición | Ventana | Qué es el `score` |
| --- | --- | --- | --- |
| `insufficient` | < 3 entradas en los últimos 7 días o ninguna de hoy/ayer | no (`target_window = null`, `id = null`, no se persiste) | **estimación base**: mismo predictor con las entradas disponibles; sin diario, solo referencia sintética + encuesta (+ ajuste personal si ya existe) |
| `preliminary` | suficiente, < 5 confirmaciones propias | sí | prior encogido y acotado (§4.1) |
| `personal` | suficiente, ≥ 5 confirmaciones | sí | ajuste personal sin acotar |

`coverage` es la fracción de los últimos 7 días con entrada (2 decimales) y `label_count` el número
de confirmaciones explícitas vigentes. La interfaz debe presentar la suficiencia por separado de la
probabilidad: un porcentaje con `insufficient` describe sobre todo la referencia simulada, no a la
persona.

## 4. Modelo poblacional y ajuste personal

1. **Poblacional:** regresión logística en Python puro (Newton-Raphson con búsqueda lineal,
   regularización L2) ajustada con perfiles del **generador sintético** (`generator.py`). No hay
   datos reales detrás. Determinista: misma semilla, mismos pesos. `model_source:
   "synthetic_population"`.
2. **Encuesta:** desplazamiento del término independiente según la frecuencia previa declarada
   (`never` −0,6; `rare` −0,3; `monthly` 0; `weekly` +0,5; `unknown` 0). Supuesto de diseño.
3. **Ajuste personal:** con las confirmaciones explícitas de **ventanas cerradas** se minimiza
   `logloss + ½·Σ λⱼ (wⱼ − priorⱼ)²` (λ 2,0 en características, 0,5 en el término independiente)
   sobre las **instantáneas de primera emisión**. `model_source` pasa a `personal_adjusted` con al
   menos una confirmación. Un `false` explícito cuenta igual que un `true`.
4. Corregir o retirar una confirmación recalcula el ajuste desde cero. La `revision` es un hash del
   conjunto de confirmaciones: volver a un estado anterior reproduce su revisión. Las estimaciones
   base en frío usan el mismo ajuste persistido y no lo modifican.

### 4.1 Calibración sin evidencia personal

Al **servir** (`model.calibrated_logit`), con menos de 5 confirmaciones:

1. **Encogimiento:** logit `w₀ + s·Σ wⱼxⱼ`, con `s = 0,5 + 0,5·e` y `e = min(etiquetas, 5)/5`.
2. **Saturación suave** entre `PRELIMINARY_BOUNDS` (1 %–85 % con 0 etiquetas, relajándose hasta
   0,5 %–99,5 % con `e = 1`), curva `tanh` de margen 1 logit, estrictamente monótona.
3. Las contribuciones de los factores se multiplican por `s`.

Es una decisión de presentación, no un reentrenamiento. Límites y `s` son supuestos de diseño, no
valores estimados. La misma calibración se aplica a la estimación base en frío.

## 5. Desglose por tipo de episodio (`dema-types-sim-1`)

No existe un modelo de tipos validado. El sistema **no** clasifica episodios ni deduce brot,
pseudobrot o fatiga a partir de síntomas, duración, infección o diagnóstico declarado, y **no**
atribuye proporciones ni pesos a la literatura clínica. La documentación clínica consultada
(`docs/evidence.md`) describe asociaciones y criterios de evaluación profesional; no aporta
probabilidades de tipo, priors numéricos ni reglas automáticas, y aquí no se usa como tal.

Cada predicción trae `type_scope` y tres filas `episode_types` en orden fijo `relapse`, `pseudo`,
`fatigue` con `{id, label, share, probability, confidence_level, diary_episodes}`:

| Campo | `type_scope = "synthetic_demo"` (cuentas demo) | `type_scope = "unavailable"` (resto) |
| --- | --- | --- |
| `share` | % condicional a empeorar de la referencia simulada (suma 100) | `null` |
| `probability` | % conjunto a 24 h derivado de `score` y la cuota | `null` |
| `confidence_level` | `"low"`: etiquetas simuladas no son evidencia sobre la persona | `"low"` |
| `diary_episodes` | recuento descriptivo de informes elegibles (§5.2) | ídem |

Fuera de la demo la interfaz debe indicar que no hay estimación validada del tipo, sin ocultar el
porcentaje global. En la demo debe rotular «simulació» junto a cada cifra.

### 5.1 Procedencia de la simulación

`episode_types.synthetic_reference(seed=2026, n=60)`: `random.Random(2026)` sortea 60 etiquetas
**simuladas** de forma **uniforme** entre los tres tipos. Las cuotas son el recuento de cada tipo
sobre 60 convertido a enteros que suman 100 por el método del mayor resto (empates en el orden fijo).
Su alejamiento de un tercio es ruido de muestreo de la simulación; no representa frecuencias en
personas con EM. Misma semilla, mismo resultado.

`probability = ⌊score · recuento/60 + 0,5⌋` (redondeo medio hacia arriba con la fracción exacta, no
con la cuota redondeada); la suma de las tres puede diferir de `score` en ±1.

### 5.2 Elegibilidad temporal de informes

`episode_types.is_eligible(episode, as_of)` solo acepta episodios con `reported_type` explícito
(`relapse|pseudo|fatigue|other`), `type_source == "clinician_reported"` (la persona comunica una
valoración profesional recibida), y `start_at`, `end_at`, `recorded_at` y `updated_at` presentes,
`end_at ≥ start_at` y `end_at`, `recorded_at`, `updated_at ≤ as_of`. No son elegibles: sospecha,
descripción propia, origen ausente o nulo, episodio abierto, filas antiguas sin timestamps de
servidor, ni fines, registros o ediciones posteriores a la emisión. `other` es elegible pero no
tiene fila. Los recuentos son descriptivos: no cambian la distribución simulada, el `score`, el
ajuste personal ni generan confirmaciones. Se leen solo los episodios de la propia cuenta.

El backend genera `recorded_at` y `updated_at` en UTC (ver `docs/contracts.md`, «Implementación en
el backend»). Una fila anterior a la migración conserva `recorded_at = null` aunque después se le
añada un tipo, así que nunca es elegible. La comparación usa el instante de emisión truncado al
segundo: un informe registrado en el mismo segundo que la emisión cuenta a partir de la siguiente.

## 6. Procedencia meteorológica

Cada bloque `weather` declara `source`, `provider`, `issued_at`, `valid_from` y `valid_to`.

| `source` | Significado |
| --- | --- |
| `forecast` | Previsión Open-Meteo obtenida ahora (`Open-Meteo (CC BY 4.0)`). |
| `cache` | Respuesta de Open-Meteo reutilizada (válida 1 h; si falla la red, hasta 12 h). |
| `synthetic` | Clima ficticio determinista (cuentas demo o `DEMA_WEATHER_MODE=synthetic`); sin red. |
| `missing` | Sin clima: campos numéricos y `provider` nulos. |
| `live` | Reservado; ningún camino lo emite hoy. |

- Solo se consulta con consentimiento climático y ubicación aproximada; se envían coordenadas
  redondeadas a un decimal, sin identificadores; timeout de 4 s; un fallo no bloquea la predicción.
- Sin consentimiento o sin ubicación el resultado es `missing`, también en demo y en modo
  sintético. `DEMA_WEATHER_MODE=off` fuerza `missing` en todas las cuentas.
- Revocar el consentimiento climático borra ubicación y caché. `issue` y `day_weather` no usan red.

## 7. Evaluación binaria (sintética)

```
python -X utf8 -m backend.forecast.evaluate --json
python -m backend.forecast.evaluate            # informe de texto; seguro en CP1252
python -m unittest tests.test_forecast -v
```

- 40 perfiles sintéticos × 60 días, semilla 2026; partición **por perfil** (25 % para evaluación,
  sin perfiles compartidos). Adaptación personal con dos perfiles que se apartan del prior.
- Métricas del predictor binario: **Brier** (error cuadrático de la probabilidad) frente a la
  **referencia de frecuencia base** del entrenamiento, y **AUROC** (discriminación por rangos).
  No hay métricas para el desglose de tipos porque no hay etiquetas de tipo, ni reales ni simuladas
  con señal: evaluarlo no tendría sentido.

| Clave JSON | Qué mide |
| --- | --- |
| `brier_model`, `brier_frequency`, `auroc` | modelo poblacional sin calibrar vs. frecuencia, ventanas suficientes |
| `brier_preliminary`, `auroc_preliminary` | tal como se sirve sin etiquetas propias (§4.1), ventanas suficientes |
| `cold.{windows,observed_rate,brier,brier_frequency,auroc}` | estimación base servida en ventanas insuficientes |
| `served_all.{windows,brier,brier_frequency,auroc}` | todas las ventanas de evaluación tal como se sirven |
| `coverage` | ventanas suficientes / total de ventanas de evaluación |
| `adaptation[*].brier_population/brier_personal` | Brier antes y después del ajuste personal |

### 7.1 Resultados (semilla 2026)

Observados por el coordinador en la revisión `56ca324` (el ajuste poblacional no ha cambiado
desde entonces):

| Métrica | Valor |
| --- | --- |
| Brier del modelo | 0,1653 |
| Brier de la frecuencia base | 0,2246 |
| Brier preliminar (servido) | 0,1973 |
| AUROC | 0,8137 |
| AUROC preliminar | 0,8161 |
| Cobertura de evaluación | 553/600 = 0,9217 |

Ese corte histórico se calcula solo sobre las **553 ventanas con entradas suficientes** y no
incluye la estimación en frío.

Las métricas de lo que realmente se sirve se observaron en `d42571f`+`de88f7f` con
`python -X utf8 -m backend.forecast.evaluate --json` (semilla 2026, datos exclusivamente
sintéticos). Son resultados de un experimento sintético, no rendimiento clínico:

| Muestra (clave JSON) | Ventanas | Brier del modelo | Brier de la frecuencia base de entrenamiento | AUROC |
| --- | --- | --- | --- | --- |
| `cold`: estimación base servida en ventanas insuficientes | 47 | 0,1554 | 0,1901 | 0,9167 |
| `served_all`: todas las ventanas de evaluación tal como se sirven | 600 | 0,1941 | 0,2219 | 0,8205 |

Las tres muestras (553 suficientes, 47 en frío, 600 servidas) no son intercambiables: no deben
compararse sus métricas como si midieran lo mismo.

Con tan pocas ventanas en frío su AUROC es muy inestable (o `null` si no hay positivos o
negativos). La prueba automática exige Brier del modelo < frecuencia, AUROC > 0,5 y mejora del Brier
con el ajuste personal.

### 7.2 Dos coberturas distintas

`data_sufficiency.coverage` describe a una persona (días con registro de los últimos 7) y la
interfaz la presenta como «dies amb registre (últims 7)». `coverage` de `evaluate` es una propiedad
del experimento sintético. No son comparables.

### 7.3 Tramos de color

`Today.tsx` colorea el score con umbrales de presentación; no tienen interpretación clínica ni
equivalen a niveles de riesgo.

## 8. Representatividad y límites por salida

- **Representatividad:** el generador fija pesos «verdaderos», ruido, ausencias y frecuencias como
  supuestos de simulación para que el problema sea aprendible. No reproduce ninguna población real
  ni subtipo de EM. Las métricas miden cuánto recupera el modelo la señal **que el propio generador
  introdujo**; no son rendimiento esperado en personas reales. La calibración en personas exigiría
  datos de validación externos que no existen.
- **`score` con `preliminary`/`personal`:** probabilidad experimental del evento autodeclarado;
  depende de la memoria y criterio de cada persona. Con < 5 confirmaciones está encogida y acotada
  (≤ 85 %): un valor alto es una señal débil.
- **`score` con `insufficient`:** estimación base dominada por la referencia sintética y la encuesta
  (y el ajuste personal si existe); no abre ventana ni se aprende de ella. No debe leerse como
  conocimiento de la situación actual de la persona.
- **`factors`:** qué entradas pesaron más en la puntuación; no son causas ni recomendaciones.
- **Desglose de tipos en demo:** números simulados sin significado clínico ni relación con la
  persona; `confidence_level` siempre `low`.
- **Desglose fuera de demo:** no estimable (`null`); `diary_episodes` solo cuenta informes
  comunicados y elegibles, sin verificarlos.
- **Clima:** ubicación aproximada, previsión que puede faltar o ser antigua; la sensibilidad al
  calor/frío es declarada, no medida.
- **Ausencias:** se imputan como neutras; muchos `missing_inputs` hacen la puntuación menos
  informativa.
- **Prototipo:** una sola instancia SQLite, sin auditoría de seguridad ni garantías de
  disponibilidad. No sustituye la consulta profesional.
