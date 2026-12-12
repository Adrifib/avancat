# Contrato: usuarios, roles, relación paciente–profesional y foro

Versión 1 · sesión del relay `dema-millor-foro-01` · base para la UI de codex-andres y el backend del puesto claude-laia.
Aditivo sobre `docs/contracts.md`: no cambia ningún endpoint existente. Todo es ficticio en la demo.

> La app es la PWA en **React** del repositorio (no hay cliente Flutter). La UI del foro se hace en React; una futura app
> Flutter o la web de profesionales consumirán este mismo contrato HTTP.

## 1. Separación de datos

| Capa | Dónde | Quién la ve |
|---|---|---|
| Identidad y autenticación | `users` (id interno UUID, `alias` de acceso `DEMO-…`, nombre, contraseña) y `sessions` | solo la propia cuenta |
| Perfil sanitario privado | `users.profile`, diario, episodios, costes, predicciones | solo la propia cuenta (y, en el futuro, profesionales con permiso explícito) |
| Rol y verificación | `account_roles` | la propia cuenta; en público solo el distintivo |
| Perfil público de comunidad | `public_profiles` (`username`) | cualquier cuenta autenticada |

**Nunca** se expone en el foro ni en ninguna respuesta pública: `id` interno de otra cuenta, `alias`, `name`, DNI/NIE,
correo, perfil sanitario, diario, episodios ni costes. El autor de una publicación es solo `{username, badge, fictitious}`.

## 2. Rol y estado de verificación (independientes)

- `role`: `"patient"` (por defecto) o `"professional"`.
- `verification`: `null` para pacientes; `"pending" | "verified" | "rejected"` para profesionales.
- **Privilegio profesional** = `role == "professional" && verification == "verified"`. Nada más lo concede.
- Una cuenta puede pedir el rol con `POST /community/professional-request`: queda `professional` + `pending`,
  **sin ningún privilegio**. El registro no acepta ningún campo de rol (el modelo rechaza campos desconocidos con 422).
- `verification` solo cambia por la herramienta administrativa (`python -m backend.community.admin …`) o por los datos
  semilla. No hay endpoint HTTP que la modifique. No se implementa la verificación real (colegiación, identidad).
- Cuentas profesionales de demo: sembradas, `verified`, con `fictitious: true`, y el distintivo dice «fictici».

## 3. Nombre de usuario (`username`)

- 3–20 caracteres: letras `a-z`, números, `_` y `.`; empieza por letra; sin `..`, `__` ni `.`/`_` al final.
- Único sin distinguir mayúsculas ni acentos (se guarda tal cual y se compara por una clave normalizada).
- Reservados (rechazados como palabra o prefijo): `admin`, `administrador`, `moderador`, `mod`, `suport`, `soporte`,
  `staff`, `oficial`, `official`, `sistema`, `system`, `root`, `dema`, `demamillor`, `millor`, `doctor`, `doctora`, `dr`,
  `dra`, `metge`, `metgessa`, `medico`, `medica`, `infermer`, `infermera`, `enfermero`, `enfermera`, `neuroleg`,
  `neurologo`, `professional`, `profesional`, `anonim`, `anonimo`, `null`, `undefined`. Así nadie parece profesional por
  el nombre: eso lo dice solo el distintivo.
- Rechazados también: forma de DNI/NIE (`12345678z`, `x1234567l`), forma de alias de acceso (`demo-…`).
- Se elige en el registro (campo opcional `username` de `POST /auth/register`) o después en `PUT /community/me`.
- Sin `username` se puede leer el foro pero no publicar.

Errores de validación de username: `422 {"detail": "<texto en català>", "code": "<código>"}` con
`code ∈ {"format", "reserved", "identifier", "taken"}` (`taken` devuelve **409**).

## 4. Relación paciente–profesional (N:M)

Tabla `care_relations`: `id`, `patient_id`, `professional_id`, `status ∈ {"pending","active","rejected","revoked"}`,
`requested_at`, `accepted_at`, `revoked_at`, `rejected_at`, `permissions` (JSON), único por pareja. Un paciente puede
tener varios profesionales y viceversa. Los permisos se guardan como objeto para poder añadir consentimiento granular:

```json
{"daily": false, "episodes": false, "predictions": false, "costs": false, "reports": false}
```

Todos `false` por defecto. **Por ahora ningún endpoint da acceso a datos del paciente**: los permisos solo se registran.

## 5. API (`/api/v1`, cookie de sesión, JSON)

Todas exigen sesión (401 si no). Las mutaciones siguen la protección de origen existente.

### Comunidad

| Método y ruta | Cuerpo | Respuesta |
|---|---|---|
| `GET /community/me` | — | `Me` |
| `PUT /community/me` | `{"username": str}` | `Me` · 409 `taken` · 422 |
| `GET /community/username-check?username=…&name=…` (sin sesión también, para el registro) | — | `{"available": bool, "code": null \| "format" \| "reserved" \| "identifier" \| "taken", "detail": str \| null}` |
| `POST /community/professional-request` | — | `Me` (`role: professional`, `verification: pending` si no estaba ya) |

`POST /auth/register` acepta además `"username": str | null` opcional; si es inválido o está ocupado, no se crea la cuenta
(422/409 con el mismo `code`). `POST /auth/demo` crea la cuenta demo con un username libre `convidat_NNNN`.

```ts
type Badge = "verified_professional" | null;
type Me = {
  username: string | null;
  role: "patient" | "professional";
  verification: "pending" | "verified" | "rejected" | null;
  badge: Badge;               // "verified_professional" solo si role=professional y verified
  fictitious: boolean;        // cuentas de demostración
  can_post_professional: boolean;
};
type Author = { username: string; badge: Badge; fictitious: boolean };
```

### Foro

| Método y ruta | Cuerpo | Respuesta |
|---|---|---|
| `GET /forum/channels` | — | `Channel[]` en orden fijo |
| `GET /forum/channels/{channel_id}/posts?before=<ISO>&limit=<1..50, def. 30>` | — | `{"posts": Post[], "next_before": ISO \| null}` (más recientes primero) |
| `POST /forum/channels/{channel_id}/posts` | `{"body": str, "reply_to": str \| null}` | **201** `Post` |
| `DELETE /forum/posts/{post_id}` | — | **204** (solo el autor; si no, 404) |

```ts
type Channel = {
  id: "general" | "consells" | "experiencies" | "professionals" | "fora-de-context";
  name: string;               // «General», «Consells», «Experiències», «Informació de professionals», «Fora de context»
  description: string;
  professional_only: boolean; // solo profesionales verificados publican; todos leen
  can_post: boolean;          // para la cuenta actual (tiene username y, si hace falta, privilegio)
  post_count: number;
  last_post_at: string | null;
};
type Post = {
  id: string; channel_id: string; body: string;  // 1–2000 caracteres, texto plano (la UI no interpreta HTML)
  created_at: string;         // UTC ISO del servidor
  author: Author; mine: boolean;
  reply_to: string | null;    // id de otra publicación del mismo canal
};
```

Errores: 404 canal o publicación inexistente; 403 `{"code": "username_required"}` sin username; 403
`{"code": "professional_only"}` en canal profesional sin privilegio; 422 cuerpo vacío/largo o `reply_to` de otro canal.

### Relación paciente–profesional

| Método y ruta | Quién | Cuerpo | Respuesta |
|---|---|---|---|
| `GET /care/relations` | cualquiera | — | `Relation[]` donde la cuenta es paciente o profesional |
| `POST /care/relations` | paciente con username | `{"professional_username": str}` | **201** `Relation` (`pending`); 403 `username_required` sin username; 404 si no es un profesional verificado; 409 si ya existe activa o pendiente |
| `PUT /care/relations/{id}` | según acción | `{"action": "accept" \| "reject" \| "revoke"}` | `Relation` |
| `PUT /care/relations/{id}/permissions` | paciente | `Permissions` | `Relation` |

`accept`/`reject`: solo el profesional y desde `pending`. `revoke`: el paciente o el profesional, desde `pending` o
`active`. Una relación `rejected` o `revoked` puede volver a pedirse (pasa a `pending` con fechas nuevas).

```ts
type Relation = {
  id: string; status: "pending" | "active" | "rejected" | "revoked"; my_side: "patient" | "professional";
  counterpart: Author;        // nunca nombre ni alias
  requested_at: string; accepted_at: string | null; rejected_at: string | null; revoked_at: string | null;
  permissions: Permissions;
};
```

## 6. Exportación y baja

- `GET /export` añade `community` (`Me`, publicaciones propias y relaciones).
- Borrar la cuenta borra perfil público, rol, publicaciones y relaciones (cascada).

## 7. Reparto de rutas exclusivas

- **claude-laia (backend)**: `backend/community/**`, cambios mínimos en `backend/core/{models,routes}.py` (username en el
  registro, demo, exportación) y `backend/app.py` (registrar el router), `tests/test_community.py`, `docs/forum.md`.
- **codex-andres (UI)**: `frontend/src/features/forum/**`, `frontend/src/screens/Welcome.tsx`,
  `frontend/src/features/profile/**`, `frontend/src/screens/Today.tsx` (solo un acceso al foro), `frontend/src/types.ts`,
  `frontend/tests/forum/**`.
- **Nadie de este trabajo toca** `frontend/src/App.tsx` ni la gamificación (son de Guillem, sesión `gamificacio-01`), ni
  el asistente, ni `docs/demo.md`. La pestaña del foro en la barra inferior se añade en la integración con Guillem.

## 8. Estado del backend (puesto claude-laia)

- Implementado en `backend/community/` (`store.py`, `routes.py`, `usernames.py`, `seed.py`, `admin.py`) con
  `tests/test_community.py` (16 pruebas). Cambios en core: `username` opcional en el registro (se valida antes de crear la
  cuenta), username `convidat_NNNN` para la demo y `community` en `/export`.
- Además del contrato: un username que contiene una palabra del nombre real (3+ letras) se rechaza con `identifier`.
- Comunidad ficticia: se siembra de forma idempotente **al abrir una cuenta demo** (no al arrancar), con dos profesionales
  verificados ficticios (`serra_neurologia`, `roca_infermeria`), un miembro ficticio (`marina_demo`) y publicaciones
  marcadas «[Contingut fictici de demostració]». Las cuentas sembradas no tienen contraseña. `DEMA_SEED_COMMUNITY=0` lo
  desactiva.
- Verificación administrativa: `python -m backend.community.admin verify|reject|pending|patient|fictitious <ALIAS>`.
- Pendiente para más adelante: moderación y denuncias, límite de frecuencia de publicación, verificación real y acceso
  de profesionales a datos según permisos.
