# Contrato: web de profesionales sanitarios

Versión 1 · sesión del relay `dema-millor-pro-01`. Amplía `docs/forum.md` (rol, verificación, username, relaciones),
sin cambiar nada de lo anterior. Todo es ficticio en la demo.

## Qué es

Los profesionales no usan la app de paciente. Tienen una **web** aparte, en la misma aplicación y con la misma estética,
servida en **`/pro/`**:

- **Acceso.** Entran con su **nombre de usuario** y contraseña. No hay encuesta, onboarding ni perfil sanitario.
- **Pantalla.** Es ancha (escritorio, al estilo de una extensión o un panel lateral) y también funciona a 390 px.
- **Pestaña Fòrum.** Ven todos los canales, y en «Informació de professionals» solo publican los verificados.
- **Pestaña Pacients:**
  - Pacientes asociados (relación N:M) y asociación por el username del paciente: la petición la acepta el paciente en su app.
  - Ficha de cada paciente con chat directo, peticiones de medicación y contacto.
  - Informes: aparecen como pendientes.

Nunca se exponen datos clínicos (diario, episodios, predicción, costes) ni la identidad privada del paciente (nombre,
alias, DNI/NIE). Los permisos de la relación siguen solo registrados (§4 de `docs/forum.md`). El chat, las peticiones
y el contacto son canales que el paciente abre al aceptar la relación, y que cierra al revocarla.

## Cuentas

- **Profesional real.** Se registra como cualquier cuenta (con username), pide el rol (`POST /community/professional-request`)
  y alguien lo verifica con la herramienta administrativa (`python -m backend.community.admin verify <ALIAS>`). No hay
  autoverificación.
- **Demo.** `POST /api/v1/pro/auth/demo` abre una cuenta profesional **ficticia** y verificada (`sanitari_demo_NNNN`,
  `fictitious: true`). Trae un paciente ficticio activo (`marina_demo`, con chat, una petición y contacto) y otro que lo
  ha pedido (`jordi_demo`, pendiente). Se desactiva con `DEMA_PRO_DEMO=0`. **En producción debe estar desactivado.**
- **Demo del paciente.** `POST /auth/demo` crea además una relación activa con `serra_neurologia` (ficticia, con tres mensajes `[Fictici]` y contacto) y una invitación pendiente de `roca_infermeria`. Se desactiva con `DEMA_DEMO_CARE=0`.
- **En la app del paciente**, el chat se abre desde la tarjeta «El teu equip sanitari» de Avui o desde Perfil, y el foro tiene su pestaña «Comunitat» en la barra inferior.

## API (`/api/v1`, cookie de sesión)

| Método y ruta | Quién | Cuerpo | Respuesta |
|---|---|---|---|
| `POST /pro/auth/login` | — | `{"username", "password"}` | `ProMe`; 401 igual si no existe, la contraseña falla o no es profesional |
| `POST /pro/auth/demo` | — | — | `ProMe` (sesión nueva) |
| `POST /pro/auth/logout` | sesión | — | 204 |
| `GET /pro/me` | profesional (cualquier verificación) | — | `ProMe`; 403 si no es profesional |
| `PUT /pro/me/contact` | profesional | `{"center", "phone", "email", "hours"}` | `ProMe` |
| `GET /pro/patients` | profesional **verificado** | — | `RelationDetail[]` (activas primero) |
| `POST /pro/patients` | verificado | `{"patient_username"}` | **201** `RelationDetail` (`pending`, `requested_by: "professional"`); 404 si no es paciente; 409 si ya está pendiente o activa |
| `GET /pro/patients/{id}` | verificado y parte de la relación | — | `RelationDetail` |

`ProMe = Me & { contact: {center, phone, email, hours} | null }` (`Me` en `docs/forum.md`).

### Relación: cambios y canales (paciente y profesional, `docs/forum.md` §5 más esto)

- `Relation` añade `requested_by: "patient" | "professional"` y `can_answer: boolean`.
- `GET /care/relations`, `POST /care/relations` y los `PUT` de acción y permisos devuelven `RelationDetail` (con `unread`, contacto e informes), para que la lista del paciente muestre los no leídos.
- `accept` y `reject` los hace **quien no hizo la petición**. Para activarla, el profesional debe estar verificado.
- `revoke` lo pueden hacer las dos partes.

| Método y ruta | Quién | Cuerpo | Respuesta |
|---|---|---|---|
| `GET /care/relations/{id}` | las dos partes | — | `RelationDetail` |
| `GET /care/relations/{id}/messages?after=<ISO>` | las dos partes, relación **activa** | — | `Message[]` (orden cronológico; marca como leídos los de la otra parte) |
| `POST /care/relations/{id}/messages` | activa | `{"body"}` (1–2000) | **201** `Message` |
| `GET /care/relations/{id}/medication-requests` | las dos partes | — | `MedicationRequest[]` (más recientes primero) |
| `POST /care/relations/{id}/medication-requests` | paciente, activa | `{"kind": "renewal"\|"new"\|"change"\|"other", "medication", "note"}` | **201** |
| `PUT /care/relations/{id}/medication-requests/{rid}` | profesional responde (`accepted`, `rejected`, `needs_visit` + `response`); paciente solo `cancelled` | `{"status", "response"}` | `MedicationRequest`; 409 si ya está resuelta |
| `PUT /care/relations/{id}/contact` | paciente | `{"phone"?, "email"?, "preferred": "chat"\|"phone"\|"email", "notes"}` | `RelationDetail` |

Sin relación activa: 409 en chat y peticiones. Un tercero recibe 404.

```ts
type RelationDetail = Relation & {
  requested_by: "patient" | "professional"; can_answer: boolean;
  unread: number; open_medication_requests: number;
  reports: { available: false };                 // informes: pendientes de implementar
  // lado profesional:
  patient_contact?: PatientContact | null;       // solo con relación activa
  // lado paciente:
  professional_contact?: ProContact | null;      // solo con relación activa
  my_contact?: PatientContact | null;
};
type Message = { id: string; from: "patient" | "professional"; body: string; created_at: string; mine: boolean; read_at: string | null };
type MedicationRequest = { id: string; kind: string; medication: string; note: string;
  status: "pending" | "accepted" | "rejected" | "needs_visit" | "cancelled"; response: string | null;
  created_at: string; answered_at: string | null };
type PatientContact = { phone: string | null; email: string | null; preferred: "chat" | "phone" | "email"; notes: string };
```

Una petición de medicación es una **solicitud administrativa**, no una prescripción. La app no recomienda medicación.

## Reparto de rutas

- **Coordinador (hilo cloud):**
  - backend: `backend/community/{pro,store,routes,seed}.py` y `tests/test_community.py`;
  - web profesional: `frontend/pro/index.html`, `frontend/src/pro/**`, `frontend/tests/pro/**`, `frontend/vite.config.ts` (entrada `pro`) y `frontend/public/sw.js` (no captura `/pro/`);
  - este documento.
- **Lado paciente en la app** (asignado a codex-andres; su worker falló y lo hizo el coordinador: ficha en `features/care/CareSheet.tsx`, E2E `frontend/tests/care/care-e2e.mjs`): `frontend/src/features/care/**`, `frontend/src/features/profile/CareRelations.tsx`,
  `frontend/src/types.ts` y `frontend/tests/care/**`.
- La pestaña Fòrum de la web reutiliza `ForumScreen` (`frontend/src/features/forum`) sin cambiarlo.
- Nadie toca `App.tsx` (Guillem), `docs/demo.md` ni `main`.
