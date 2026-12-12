# Modelo de predicción — Demà, millor

> **Estimació experimental — model simulat, no validat clínicament.**
> El modelo es un prototipo. No diagnostica, no clasifica episodios, no recomienda tratamiento y no
> ha sido evaluado con datos de pacientes. Todas las cifras de este documento proceden de datos
> **sintéticos** y ninguna constituye una garantía clínica.

Código: `backend/forecast/` (`features.py`, `model.py`, `service.py`, `episode_types.py`,
`weather.py`, `generator.py`, `evaluate.py`). Versiones: binario `dema-logit-synth-3`; desglose de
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
- Un episodio marcado como brote o con signos de alarma **no** cambia el score. Si empezó en los
  últimos 7 días, `GET /predictions` devuelve `recent_crisis: true` y la pantalla Avui muestra un
  aviso por encima de la cifra y oculta la frase de la banda. El margen de 7 días es un supuesto de
  diseño sin validación clínica.
- Las respuestas 401/403 y los errores de red no producen ninguna predicción.

## 2. Ventanas e instantáneas de primera emisión

- Una ventana es un intervalo **semiabierto `[start_at, end_at)` de 24 h exactas**.
- Empieza en la primera emisión **con datos suficientes y registro del día** posterior al cierre de
  la anterior. Sin el registro de hoy se muestra el score pero `target_window` es nulo: la
  instantánea no tendría los datos del día. Es la única condición que abre ventanas entrenables. Las ventanas de una persona **nunca se solapan**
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

- **Referencia personal:** línea base del perfil; si falta, **mediana** de los registros de entre 90
  y 7 días antes, sin contar los días marcados como empeoramiento (mínimo 7 valores); si no, un valor
  por defecto. En la práctica las dos primeras semanas usan los valores por defecto.
- **Síntomas:** manda el que más haya empeorado respecto a su referencia; si ninguno ha empeorado, la
  media de las desviaciones.
- **Temperatura:** calor con la máxima y frío con la mínima de las próximas 24 h; si faltan, la
  temperatura puntual.
- **Ausente ≠ cero.** Un `0` es un dato. Un `null` se imputa como neutro solo al puntuar y se declara
  en `missing_inputs`. «Com sempre» (`usual`) cuenta como línea base.
- **Suficiencia** (`data_sufficiency = {level, coverage, label_count}`):

| `level` | Condición | Ventana | Qué es el `score` |
| --- | --- | --- | --- |
| `insufficient` | < 3 entradas en los últimos 7 días o ninguna de hoy/ayer | no (`target_window = null`, `id = null`, no se persiste) | **estimación base**: mismo predictor con las entradas disponibles; sin diario, solo referencia sintética + encuesta (+ ajuste personal si ya existe) |
| `preliminary` | suficiente, < 5 confirmaciones propias | sí, si hay registro de hoy | modelo servido (§4.1) |
| `personal` | suficiente, ≥ 5 confirmaciones | sí, si hay registro de hoy | modelo servido (§4.1); el nivel solo cambia la etiqueta |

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
   `logloss + ½·Σ λⱼ (wⱼ − priorⱼ)²` (λ 8,0 en características, 3,0 en el término independiente; el
   prior es `serving_prior`, §4.1)
   sobre las **instantáneas de primera emisión**. `model_source` pasa a `personal_adjusted` con al
   menos una confirmación. Un `false` explícito cuenta igual que un `true`.
4. Corregir o retirar una confirmación recalcula el ajuste desde cero. La `revision` es un hash del
   conjunto de confirmaciones: volver a un estado anterior reproduce su revisión. Las estimaciones
   base en frío usan el mismo ajuste persistido y no lo modifican.

### 4.1 Prudencia del modelo servido

1. **Encogimiento del punto de partida** (`model.serving_prior`): los pesos de las características del
   prior (población + encuesta) se multiplican por `SHRINK_NO_LABELS = 0,75` **antes** del ajuste
   personal. El término independiente no cambia. No hay ningún factor que dependa del número de
   etiquetas: una respuesta solo cambia el resultado a través de los pesos que ajusta, así que un
   «No» nunca sube la puntuación de esos mismos datos ni un «Sí» la baja.
2. **Saturación suave** (`model.served_logit`) entre `SCORE_BOUNDS` (1 %–85 %), siempre, con curva
   `tanh` de margen 1 logit: es la identidad entre el 3 % y el 68 % aproximadamente y comprime por
   fuera.
3. Las contribuciones de los factores son `wⱼxⱼ`, sin escalar; la saturación no se reparte entre ellas.

`0,75`, las cotas y los λ son supuestos de diseño, no valores estimados. **Coste conocido:** en los
datos sintéticos lo servido sigue algo corto (11 semillas, sin etiquetas: probabilidad media 32 %
frente a 39 % observado). En 200 perfiles sintéticos el Brier de lo servido es
0,139 / 0,139 / 0,137 / 0,135 con 0 / 5 / 15 / 60 etiquetas, frente a 0,134 del poblacional sin
encoger ni adaptar. Con 0,5 la diferencia era mucho mayor (un «40–60 %» ocurría el 83 % de las veces).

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

- 200 perfiles sintéticos × 60 días, semilla 2026; partición **por perfil** (150 para ajustar y 50
  para evaluar, sin perfiles compartidos). Adaptación personal con dos perfiles que se apartan del prior.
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
| `adaptation[*].brier_population/brier_personal` | Brier de lo servido antes y después del ajuste personal |
| `adaptation[*].brier_unshrunk` | referencia: el poblacional sin encoger en los mismos días |

### 7.1 Resultados (semilla 2026)

Obtenidos con `dema-logit-synth-3`. **No son comparables con los de versiones anteriores:** el
generador etiqueta los días con las mismas características que usa el modelo, así que al cambiarlas
cambian también las etiquetas.

| Métrica | Valor |
| --- | --- |
| Brier del modelo (poblacional sin encoger) | 0,1296 |
| Brier de la frecuencia base | 0,2396 |
| Brier sin etiquetas, tal como se sirve | 0,1369 |
| AUROC / AUROC servido | 0,8905 / 0,8897 |
| Cobertura de evaluación | 2741/3000 = 0,9137 |
| Tasa observada / probabilidad media del modelo sin encoger | 0,3966 / 0,4146 |

| Muestra (clave JSON) | Ventanas | Brier servido | Brier de la frecuencia base de entrenamiento | AUROC |
| --- | --- | --- | --- | --- |
| `cold`: estimación base servida en ventanas insuficientes | 259 | 0,1687 | 0,2174 | 0,742 |
| `served_all`: todas las ventanas de evaluación tal como se sirven | 3000 | 0,1396 | 0,2377 | 0,882 |

| Adaptación (88 etiquetas, 60 ventanas posteriores) | Poblacional servido | Poblacional sin encoger | Personal |
| --- | --- | --- | --- |
| `sensible_calor` | 0,1541 | 0,1405 | 0,1494 |
| `estres_son` | 0,1582 | 0,1369 | 0,1518 |

Las tres muestras (2741 suficientes, 259 en frío, 3000 servidas) no son intercambiables: no deben
compararse sus métricas como si midieran lo mismo. La mejora «personal frente a poblacional
servido» no debe presentarse sola: parte de ella solo deshace el encogimiento.

Con tan pocas ventanas en frío su AUROC es muy inestable (o `null` si no hay positivos o
negativos). La prueba automática exige Brier del modelo < frecuencia, AUROC > 0,5 y mejora del Brier
con el ajuste personal frente al poblacional servido.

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
  depende de la memoria y criterio de cada persona. Siempre acotada (≤ 85 %) y con el punto de partida
  encogido (§4.1): sirve más para ordenar días que como probabilidad exacta.
- **Peso del calor:** solo un 10 % de las ventanas sintéticas de entrenamiento tienen calor, y el peso
  aprendido es inestable (0,20 con la semilla 2026; entre 0,11 y 1,26 con las semillas 1-10 y 2026).
  Con los pesos actuales el calor mueve poco la puntuación.
- **Línea base:** quien empieza a usar la app en plena mala racha y no marca «he empeorado» la acaba
  tomando como normal a partir del día 14.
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
