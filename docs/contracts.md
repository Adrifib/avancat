# Contrato HTTP v1

La PWA React consume `/api/v1` en su propio origen. En desarrollo Vite reenvía `/api` al backend. El frontend muestra las etiquetas en catalán. FastAPI y SQLite gestionan validación, privacidad, cálculos y persistencia.

## Convenciones

- El cuerpo es JSON. Los errores tienen `{"detail":"Missatge en català"}` y estado 400/401/403/404/409/422. El cliente también acepta un arreglo `detail` de validación.
- Fechas de diario y costes ISO YYYY-MM-DD. Timestamps UTC ISO-8601 con offset. Zona IANA, por defecto Europe/Madrid. Céntimos enteros EUR. IDs UUID. Los valores ausentes son null o una clave omitida.
- Cookie HttpOnly `dema_session` con token opaco, SameSite=Lax o Strict, Secure bajo HTTPS. Mutaciones de navegador con origen propio. Todas las rutas salvo registro, sesión inicial y demo requieren sesión. Al revocar salud, bloquear lectura y escritura de diario, episodios, predicciones, datos de perfil sanitario y costes. Permitir sesión, consentimiento, exportación y borrado. No exponer credenciales en exportaciones ni registros.

## Identidad y registro

| Método y ruta | Entrada | Salida |
|---|---|---|
| POST /auth/register | `{alias,password,name}`, alias `DEMO-[A-Z0-9]{4,16}`, contraseña mínimo 8 | Session |
| POST /auth/login | `{alias,password}` | Session |
| POST /auth/logout | vacío | 204 |
| POST /auth/demo | vacío | Session sintética privada, nueva por inicio |
| GET /auth/session | vacío | Session |
| DELETE /auth/account | vacío | 204 |
| PUT /consents | `{health,weather,research}` booleanos explícitos | Session |
| PUT /profile | Profile sin `consents` | Session |
| GET /export | vacío | descarga JSON propia |
| GET /catalog | vacío | arreglo de `{id,label,category,kind,options}`, options arreglo de cuatro etiquetas para valores 0 a 3 |
| GET /daily | vacío | `{entries: Daily[], streak:{current,best}}`, reciente primero |
| PUT /daily/{date} | `{values,usual,worsening}` | Daily |
| DELETE /daily/{date} | vacío | 204 |
| GET /episodes | vacío | Episode[] |
| POST /episodes | `{start_at,end_at,symptoms,intensity,impact,notes,infection,classification}` + opcionales `{symptom_change,reported_type,type_source}` | Episode con id |
| PUT /episodes/{id} y DELETE /episodes/{id} | misma entrada o vacío | Episode o 204 |

`Session = {user:{id,alias,name,demo},profile,consents:{health,weather,research,version,updated_at},today}`. Salud y clima desactivados al dar de alta. `Profile = {complete,timezone,diagnosis,favorites,baseline,heat_sensitivity,cold_sensitivity,typical_sleep,triggers,prior_frequency,prior_impact,prior_signs,last_worsening,location}`. Opcionales salvo `complete` booleano y `timezone`. `diagnosis`: rrms/spms/ppms/unknown. `favorites`: 0-2 IDs de síntomas, excluida fatiga. `baseline`: mapa ID a 0-3. Sensibilidad: 0-3. `typical_sleep`: calidad 0-3. `triggers` y `prior_signs` son arreglos de strings. `prior_frequency`: never/rare/monthly/weekly/unknown. `prior_impact`: 0-3. `last_worsening`: fecha local. `location`: null o `{mode:"city"|"gps",city?,latitude?,longitude?}`. Ciudades admitidas Barcelona, Girona, Lleida, Tarragona. Guardar coordenadas GPS redondeadas a un decimal, limpiar selección al revocar el permiso. Un perfil demo nunca solicita previsión real.

`Daily = {date,timezone,created_at,updated_at,values,usual,worsening,complete,weather}`. Catálogo de IDs `fatigue,pain,sleep_quality,activity,stress,mood,concentration,weakness,sensory,vision,mobility,spasticity,urinary,infection,thermal_exposure,medication_change`. Valores 0-3 o null (contexto ternario 0=no, 1=sí, null=no sé). Mayor es peor en síntomas y estrés, mejor en son y ànim, más actividad en activity. `worsening` es true/false/null y contextual para el día. `usual` booleano. Completo con `usual` explícito, o 4 valores ordinales de bienestar/síntomas distintos de null. Cuenta el registro retrospectivo. `weather` usa Weather o null (puede venir de una emisión para esa fecha). Upsert por usuario y fecha.

`Episode` usa timestamps UTC, `symptoms` arreglo de IDs, `intensity` 1-3, `impact` 0-3, `infection` true/false/null y `classification` self_reported/pending_review. Las operaciones de episodios no generan etiquetas por sí solas. La procedencia (`symptom_change`, `reported_type`, `type_source`, `recorded_at`, `updated_at`) se detalla en «Revisión del predictor tras PR #4».

## Asistente de voz

| Método y ruta | Entrada | Salida |
|---|---|---|
| GET /assistant | vacío | `{transcription:boolean,max_seconds}` |
| POST /assistant/voice | cuerpo binario `audio/*` (webm, ogg, mp4 o wav; máximo 3 MB y 60 s) | `{transcript,values,mentioned,usual,worsening}` |

Ambas exigen sesión y consentimiento de salud; el POST pasa además la comprobación de `Origin`. La voz se transcribe en el propio servidor con Whisper (faster-whisper, CPU, idioma fijo `ca`) y el audio no se guarda. Los síntomas se reconocen con reglas locales (`backend/assistant/rules.py`); no se llama a ningún servicio externo. `values` solo contiene niveles dichos explícitamente; `mentioned` son campos nombrados sin nivel, que la persona elige en la pantalla de confirmación. El endpoint no escribe en el registro: la confirmación usa `PUT /daily/{date}`.

Errores: 413 (tamaño o duración), 422 (no es audio, ilegible o sin voz), 429 (límite de uso por usuario, IP o global diario; variables `DEMA_VOICE_*`), 503 (sin modelo o cola llena). Sin `DEMA_WHISPER_MODEL` el botón no se muestra.

## Predicción

| Método y ruta | Entrada | Salida |
|---|---|---|
| GET /predictions | vacío | `{current:Prediction,pending:Window[],outcomes:Outcome[],recent_crisis:boolean,model:{label_count,version,revision}}` |
| GET /weather | vacío | Weather |
| PUT /outcomes/{id} | `{worsening:true|false|null}` | Outcome |

`Window = {id,start_at,end_at,episode_suggested}`. `Outcome = {id,start_at,end_at,worsening,updated_at}`. Los 24 h exactos empiezan en la primera emisión con suficientes entradas y registro del día (fecha local de la emisión); sin él, `current.score` se devuelve igual y `target_window` e `id` son null. Cada ventana es semiabierta [inicio, fin), no se solapa con ventanas posteriores y solo se entrena una vez por resultado explícito tras el cierre. Una respuesta null elimina el resultado de entrenamiento. Una edición contemporánea puede producir una revisión dentro de la ventana con las últimas entradas; el aprendizaje conserva las características de la primera emisión. Las confirmaciones de ventanas pasadas son editables. `episode_suggested` señala un episodio registrado que se solapa y cuya intensidad o impacto es al menos 2, sin sustituir confirmación.

`recent_crisis` es true si la cuenta tiene un episodio con `reported_type:"relapse"` o con `crisis_signs` cuyo `start_at` cae en los 7 días anteriores a la consulta. No cambia `score` ni genera etiquetas; la interfaz muestra un aviso por encima de la cifra.

`Prediction = {id,target_window:{id,start_at,end_at}|null,generated_at,score,model_version,model_source,data_sufficiency,factors,missing_inputs,disclaimer,weather}`. `score` entero 0–100 para emisiones nuevas, con null admitido al leer instantáneas antiguas. Suficiencia `{level:"insufficient"|"preliminary"|"personal",coverage,label_count}`. Factores `{id,label,contribution}`, contribución firmada en logit, hasta tres. Etiqueta visible «Estimació experimental — model simulat, no validat clínicament».

`Weather = {source:"forecast"|"live"|"cache"|"synthetic"|"missing",provider,issued_at,valid_from,valid_to,temperature_c,temperature_max_c,temperature_min_c,humidity_pct,pressure_hpa,temperature_change_c,temperature_range_c}`. Variables nullable. `temperature_c` es la de la hora de emisión; `temperature_max_c` y `temperature_min_c`, la máxima y la mínima de las 24 h siguientes (null con menos de 12 horas de datos; las usa el predictor para calor y frío). Presión al nivel del mar. La solicitud externa se limita a coordenadas aproximadas. El guardado del diario no hace llamadas de red.

## Costes

`Expense = {id,date,category,amount_cents,description,status,aid_ids}`. Categorías therapy/transport/adaptation/care/medication/other. Estado paid/planned. `Aid = {id,type,applied_on,status,resolved_on,expected_cents,description}`. Tipos disability/dependence/benefit/other. Estados pending/approved/denied/withdrawn. `Payment = {id,date,amount_cents,expense_id,aid_id}`. Al menos un vínculo por cobro. `GET`, `POST`, `PUT /{id}` y `DELETE /{id}` en `/expenses`, `/aids` y `/payments`. GET devuelve listas. POST/PUT recibe entidad sin id y devuelve entidad completa. DELETE devuelve 204. `GET /costs/summary` devuelve `{currency,as_of,gross_cents,reimbursements_cents,net_cents,unallocated_aid_cents,waiting:{gross_cents,historical_net_cents,current_net_cents},by_category,by_month,by_aid}`. Desglose de categorías y meses mediante mapas clave a gasto bruto en céntimos. Por ayuda se devuelve un arreglo `{aid_id,cutoff,first_payment_on,days_to_resolution,days_to_first_payment,elapsed_days,gross_cents,historical_net_cents,current_net_cents}`. Incluir solo gastos pagados. Solo gastos expresamente vinculados dentro de sus fechas. Fin inclusivo: primer cobro o cierre denegado/desistido o fecha de corte actual. Historial descuenta reembolso real hasta el corte aplicable. Vista global deduplica cada gasto, con el último corte de sus esperas aplicables. Prestaciones sin gasto se muestran aparte.

## Interfaces internas de integración

- `backend.core` es dueño de `router`, `schema(conn)`, catálogo, `db`, `require_user`, `require_health`. `backend.costs.router` y `backend.forecast.router` declaran sus prefijos desde el módulo y montan bajo `/api/v1`. `db(request)` es dependencia generadora que entrega `sqlite3.Connection` con `sqlite3.Row`, transacción automática (commit/rollback) y foreign keys. `require_user` / `require_health` devuelven un dict con `id,alias,name,demo,profile,consents,today` (profile/consents ya decodificados). Importar desde `backend.core`. App guarda ruta SQLite en `app.state.db_path`. Los módulos exponen `schema(conn)` y manejan sus tablas con claves foráneas hacia `users(id)`. Usar UTC al comparar timestamps. Escribir en una transacción serializable vía SQLite, con guardas de unicidad para reintentos.
- Core usa tablas `users`, `daily_entries`, `episodes`. Para integración expone `read_days(conn,user_id)` y `read_episodes(conn,user_id)` (API serializada) y `local_today(profile)`. Puede llamar en runtime a `backend.forecast.day_weather(conn,user)` para adjuntar previsiones guardadas, sin red. Core exporta sus datos y puede consultar `backend.costs.export_data(conn,user_id)` y `backend.forecast.export_data(conn,user_id)`. Core llama desde POST demo `backend.demo.seed_user(conn,user)` tras crear el usuario, el consentimiento y las preferencias sintéticas.
- Forecast expone `issue(conn,user,as_of,weather=None)`, `save_outcome(conn,user,window_id,worsening,as_of)` y `synthetic_weather(as_of,profile_key="default")` para el seed. `as_of` es datetime UTC. `issue` devuelve Prediction. El seed llama con un usuario ya creado y filas de diario insertadas por orden cronológico. Forecast expone ejecución de evaluación `python -m backend.forecast.evaluate`.
- Costes expone `seed_demo(conn,user_id,today)`, donde today es `datetime.date`.
- Frontend core importa `Costs` como export default de `frontend/src/features/costs/Costs.tsx`. Props vacías. Importa `api<T>(path,options?:RequestInit)` desde `frontend/src/api.ts`, path empieza por / y omite /api/v1, body ya serializado. Estilos base y shell del propietario frontend. Costes adjunta su CSS con clases prefijadas.
## Revisión del predictor tras PR #4

Este contrato se aplica al prototipo con datos ficticios. El evento del modelo binario es que la persona **confirme un empeoramiento autodeclarado en las próximas 24 horas**. La probabilidad experimental se devuelve como `current.score` entero 0–100 en cualquier respuesta autorizada de predicción, también con historial vacío. La presentación identifica su origen sintético y la suficiencia de datos. Una estimación base no abre una ventana entrenable si faltan las entradas requeridas. No se inventan predicciones para respuestas 401/403 o errores de red. Las ventanas e instantáneas existentes se conservan.

`EpisodeInput` y la respuesta `Episode` mantienen `classification`, `symptoms`, inicio y final. Se añaden campos opcionales `symptom_change: "new"|"usual_worse"|"unknown"|null`, `reported_type: "relapse"|"pseudo"|"fatigue"|"other"|null` y `type_source: "suspected"|"self_reported"|"clinician_reported"|null`. Si se especifica un tipo debe especificarse su origen y viceversa. `clinician_reported` significa que la persona consigna una valoración que recibió de un profesional. `recorded_at` y `updated_at` se emiten en UTC y son atributos de servidor. Filas anteriores a la migración pueden tener estos campos nulos. Los síntomas se eligen del catálogo y no determinan por sí mismos ningún tipo. Las señales incluyen cambios de visión, fuerza, sensibilidad, movilidad y fatiga, presentados como síntomas observados.

Implementación en el backend (`backend/core/store.py`, `backend/core/models.py`):

- **Migración.** `schema(conn)` añade a `episodes` las columnas que falten (`ALTER TABLE ... ADD COLUMN`, con `CHECK` de los valores permitidos) y es idempotente: repetir el arranque o ejecutarla desde dos procesos no duplica columnas ni modifica filas. Las filas existentes conservan `null` en los cinco campos.
- **Par tipo/origen.** `reported_type` y `type_source` se envían juntos y ambos nulos o ambos con valor; si no, `422`. Enviar solo uno de los dos también da `422`, incluso en PUT.
- **Edición.** En PUT, omitir `symptom_change` o el par conserva lo guardado (clientes anteriores no borran la procedencia); enviarlos como `null` los borra. `classification` sigue siendo obligatoria y no cambia con el tipo.
- **Timestamps de servidor.** `recorded_at` se fija al crear y no cambia nunca; `updated_at` se fija al crear y avanza solo si cambia algún campo editable, de modo que reintentar el mismo PUT es idempotente. Una fila anterior a la migración mantiene `recorded_at = null` aunque se edite: el servidor no inventa cuándo se registró, y por tanto nunca es elegible como informe de tipo. Si un cliente reenvía `recorded_at`/`updated_at` (p. ej. el Episode leído), se aceptan y se ignoran; otras claves desconocidas siguen dando `422`.
- **Privacidad y alcance.** Los cinco campos viajan en `GET /episodes` y en `GET /export`, solo para la propia cuenta (otra cuenta recibe `404`). Con salud revocada, `/episodes` da `403` y la exportación sigue disponible.

`Prediction.type_scope` es `"synthetic_demo"` o `"unavailable"`. Los tres tipos de Avui traen `id, label, share, probability, confidence_level, diary_episodes`. Fuera de una demo explícitamente sintética, `share` y `probability` son nulos hasta que exista un modelo de tipos validado con datos adecuados. La UI presenta los tipos como no estimables, sin ocultar el porcentaje de empeoramiento. En demo pueden ser números de una distribución reproducible sobre etiquetas simuladas, con aviso local de simulación. `share` es condicional a empeorar y `probability` es la estimación conjunta a 24 h. `confidence_level` indica suficiencia de evidencia, sin mostrar un porcentaje de confianza o una alegación de validación clínica.

El ajuste del modelo binario sigue usando la encuesta, la referencia, diarios anteriores y confirmaciones explícitas de ventanas cerradas. Para cualquier ajuste por tipo se usan solamente episodios terminados con `type_source == "clinician_reported"` y un tipo explícito, con fin, registro y última edición a más tardar en `as_of`. Un episodio abierto, una sospecha, una fila antigua sin origen o una edición posterior no cuentan como etiqueta clínica ni como confirmación del modelo binario. Mantener el aislamiento por cuenta.
