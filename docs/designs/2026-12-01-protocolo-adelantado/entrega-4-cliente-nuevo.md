# Entrega 4 (protocolo 0.18): crear un cliente desde la aplicación

Detalle de la cuarta y última entrega del plan `design_draft.md`. Escrito por Claude Code (Opus 5.5) el 2026-12-01. Dos
peticiones: Listado de Rutas (`routes`) y Nuevo Cliente (`newclient`). Sin migración.

Rardiel, 2026-12-01 (diálogo de preguntas), sobre si la aplicación puede guardar un cliente sin hacer el envío: «Sí, que
lo guarde antes (Recomendado)». La web no se lo deja a un Cajero: allí el cliente nuevo se guarda junto con el envío.

## Lo comprobado (en el código, tras la entrega 3)

- **`registerRemittanceClient(state, actor, draft, side = "recipient", otherClientId?)`**
  (`remittance-client-registration.ts`), en este orden:
  1. `remittances.clients.create`;
  2. la ruta existe y, si quien pide es un Cobrador, es suya (`ROUTE_NOT_FOUND`);
  3. otra ficha con la misma cédula o pasaporte (`documentKey`: sin espacios ni guiones, en mayúsculas): inactiva,
     `CLIENT_INACTIVE_EXISTS`; activa, `CLIENT_ALREADY_EXISTS`. Con `side` `sender` y un Cobrador, la de otra ruta es
     `CLIENT_OTHER_ROUTE`; con `recipient`, no;
  4. código `CLI…` e identificación interna `INT…` de la serie; la ficha nace activa y, sin moneda, en pesos.
- **`remittanceClientDraft`** (`client-schema.ts`): nombre de 1 a 160 con alguna letra; identificación obligatoria, hasta
  80, con letras, números, espacios, guiones, puntos y barras; teléfono vacío o de 8 a 15 dígitos; dirección hasta 240;
  ruta; moneda opcional.
- **Las rutas** que la web ofrece para una ficha nueva son `clientRoutes` del snapshot: todas, o las suyas si es un
  Cobrador, y solo con `remittances.clients.create`. No miran si la ruta está activa.
- **El permiso** lo tienen Administración, un Cajero y un Cobrador; `authorizeRequest` de `POST /api/envios` pide
  además `remittances.create` y `remittances.view`.
- **`guardCatalogChanges`** comprueba que un Cobrador con permisos adicionales no toque clientes de otra ruta.
- **Desde la aplicación hoy** no se puede crear ninguna ficha: hace falta la central.

## Las peticiones

### Listado de Rutas: `/cyp_routes?idSesion`

Responde `OK|FechayHora|Rutas`, con `idRuta;Nombre` por registro: las mismas que la web ofrece para una ficha nueva,
por nombre. Sin páginas. Sin ninguna ruta, `ORC` con «No hay rutas para registrar clientes. Avise al Administrador»:
es una configuración que falta en la central, y repetir no la arregla.

### Nuevo Cliente: `/cyp_newclient?idSesion|idOperacion|Nombre|Identificacion|Telefono|Direccion|idRuta|idMoneda`

- **Siempre 8 datos** (7 pipes). `Telefono`, `Direccion` e `idMoneda` pueden ir vacíos.
- Responde `OK|FechayHora|Cliente`, con los 8 datos de Datos del Cliente (2.2).

| Dato | Reglas |
| --- | --- |
| `idOperacion` | Como en Registrar Envío: 8 a 64 caracteres. |
| `Nombre` | Obligatorio, hasta 160, con alguna letra. |
| `Identificacion` | Cédula o pasaporte. Obligatoria, hasta 80. |
| `Telefono` | Vacío, o de 8 a 15 dígitos. |
| `Direccion` | Vacía, o hasta 240. |
| `idRuta` | Uno de Listado de Rutas. |
| `idMoneda` | La moneda preferida del cliente. Vacío, pesos. |

### El orden de las comprobaciones

1. La sesión y el permiso (`SNE`, `SNA`, `SPE`).
2. Los datos (`PIN`, con el primero que esté mal, en el orden de la petición; una identificación `INT…` o `CLI…`, también).
3. El `idOperacion`: la misma petición repetida responde la ficha; con otros datos, `OPD` con el `idCliente` que se creó.
4. La ruta (`PIN` con `idRuta`).
5. La identificación, comparada solo por sus letras y números: si la tiene una ficha activa, `CYE` (nuevo, «Cliente Ya
   Existe») con su `idCliente`; si todas las que la tienen están inactivas, `CIN` con el `idCliente` de la primera.

### Cómo se programa

| Archivo | Qué |
| --- | --- |
| Modificar `app/server/src/text-protocol.ts` | `routes` y `newclient` en `PROTOCOL_COMMANDS`, `PROTOCOL_PARAMETERS` y `REQUIRED` (1 y 8); `newclient` en `FIXED_DATA`; mensaje de `CYE`; `CLIENT_SEQUENCE_EXHAUSTED` en `CENTRAL_SETUP`. |
| Modificar `app/server/src/text-protocol-routes.ts` | `routeList`, `newClient`, `clientRecord` (los 8 datos, compartida con `client`), `documentOf` y `ACCESS`. |
| Modificar `app/server/src/remittances.ts` | `remittanceClientRoutes`, sacada del snapshot sin cambiarlo. |
| Modificar `app/server/test/text-protocol.test.ts` y `text-protocol-format.test.ts` | Las pruebas de abajo. |
| Renombrar y modificar `docs/protocolo-cyp/Protocolo CYP 0.17.txt` a `0.18` | El contrato. |
| Modificar `docs/PROTOCOLO-TEXTO-PLANO.md` y `docs/API_CONTRACTS.md` | Al día. |

- `ACCESS.routes` y `ACCESS.newclient`: `POST /api/envios` (pide crear y ver envíos) y `remittances.clients.create`.
- El texto pasa por `typedText` y luego por cada dato de `remittanceClientDraft`, en el orden del protocolo.
- `newclient` sigue el molde de la caja: fila de `idempotency` propia (`cyp:usuario:client:idOperacion`), que guarda solo
  el `clientId`. La huella cuenta la moneda por su código, y vacía es el peso.
- La ruta y la identificación se comprueban antes de llamar a `registerRemittanceClient` (con `recipient`, el de por
  defecto: la petición no dice para qué lado es), que las vuelve a comprobar con sus reglas.
- En la repetición se responde la ficha como está ahora; si la inactivaron, `CIN`.
- Traza `/cyp_newclient` con el `id` de la ficha.

## El documento (0.18)

- Renombrar el contrato a `0.18`. Secciones **2.3 Listado de Rutas** y **2.4 Nuevo Cliente**, marcadas como propuesta.
- Avisos de 2.4: buscar antes (Listado de Clientes por la cédula); con `CYE`, pedir Datos del Cliente y que el usuario
  confirme que es esa persona antes de usarlo; el cliente queda guardado aunque el envío no se llegue a hacer; la
  aplicación no puede corregir ni borrar una ficha; un cliente de otra ruta no sirve de remitente a un Cobrador (`CFR`).
- Lo que deja de ser cierto: «No incluido» (sale crear un cliente), «Errores» (`CYE`; `CIN` y `OPD` también aquí), el
  índice, «Lo nuevo», la pregunta 1, el punto 13, la `VersionApp` y dónde se dice qué peticiones se repiten con el mismo
  `idOperacion`.
- `docs/PROTOCOLO-TEXTO-PLANO.md` y `docs/API_CONTRACTS.md`, al día.

## Lo que cuesta

- **Pueden quedar clientes sin ningún envío.** Es lo que Rardiel aceptó. Va a «Antes de producción».
- **Con un `idSesion` robado** se pueden llenar los clientes de fichas falsas: el único freno es el límite de 120
  peticiones por minuto y dirección IP, durante las 8 horas de la sesión. No hay borrado de clientes.
- **`CYE` dice qué ficha tiene una cédula.** La misma cuenta ya lo averigua con Listado de Clientes. `CIN` da además el
  número de una ficha inactiva, que la web no da.
- **Por GET**, los datos de la persona viajan en la dirección. El contrato recomienda POST.

## Pruebas

- **Rutas:** las mismas del snapshot de la web, por nombre; un Cobrador, solo las suyas; un Supervisor, `SPE`.
- **Alta:** se crea una ficha, con código e identificación interna, en su ruta, con su moneda; la respuesta es la de
  Datos del Cliente; sale en Listado de Clientes por su cédula; con ella se registra un envío.
- **Repetición:** la misma petición no crea otra ficha; con la moneda por número o por código es la misma; con otros
  datos, `OPD` con su `idCliente`. Un intento rechazado deja libre su `idOperacion`. El de un envío no choca con el de un
  cliente.
- **Ya existe:** con guiones, espacios y minúsculas, `CYE` con el `idCliente`; inactiva, `CIN`; nada se crea.
- **Datos:** cada uno vacío y mal escrito; 7 y 9 datos; `VersionApp`; la versión en lugar de la moneda, `PIN`.
- **Cobrador:** en su ruta, sí; en otra, `PIN idRuta`.
- **Generales:** `pnpm typecheck`, suite del servidor, `pnpm build:public` y un recorrido contra PostgreSQL real. En la
  demo, con `cob`, solo lo que no cambia nada: el listado de rutas y un alta con datos mal escritos (`PIN`).

## Revisión

Un revisor nuevo (`egm-codebase-details`), el 2026-12-01, sobre este detalle y el código que toca, antes de programar.
**Sin bloqueantes:** aparte de lo autorizado, no vio nada que la web niegue. Tres mayores y diez menores:

| Hallazgo | Qué se hizo |
| --- | --- |
| **Mayor.** Con dos fichas de la misma cédula y una inactiva, podía salir `CIN` por el orden. | Se busca entre todas: manda la activa. Prueba en los dos órdenes. |
| **Mayor.** `001.1234567.8` crearía otra ficha aunque exista `001-1234567-8` (la web solo quita espacios y guiones). | Se compara solo por letras y números (`documentOf`). Prueba. |
| **Mayor.** `INT00000031` o `CLI…` como identificación se aceptarían. | `PIN`. Prueba. |
| La fila de `idempotency` guardaría la respuesta entera, con datos de la persona. | Solo el `clientId`. Prueba. |
| La repetición daría los datos de una ficha ya inactiva. | `CIN`, como Datos del Cliente. Prueba. |
| «El primero que esté mal» no salía del esquema en el orden de la petición. | Se comprueba dato a dato en ese orden. Prueba. |
| Errores sin definir (`ROUTE_NOT_FOUND`, `CLIENT_SEQUENCE_EXHAUSTED`, mensaje de `OPD`). | La ruta se comprueba antes (`PIN`); el agotamiento, en `CENTRAL_SETUP`; `OPD` con su mensaje. |
| «El límite de peticiones lo frena» era demasiado. | Dicho con sus números. |
| Los datos viajan en la dirección por GET. | POST recomendado, y en «Antes de producción». |
| `CIN` da el número de una ficha inactiva. | Dicho. |
| El teléfono no estaba completo en el documento. | Completado. |
| Moneda vacía y `1`: ¿la misma petición? | Sí. Prueba. |
| El detalle no decía qué archivos se crean o cambian. | Tabla arriba. |
