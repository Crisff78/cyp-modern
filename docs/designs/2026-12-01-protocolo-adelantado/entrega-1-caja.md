# Entrega 1 (protocolo 0.15): la Caja de Remesas desde la aplicación

Detalle de la primera entrega del plan `design_draft.md`. Escrito por Claude Code (Fable 5.2) el 2026-12-01, con lo
resuelto de la revisión EGM. Cuatro peticiones: Estado de la Caja (`cash`), Abrir Caja (`cashopen`), Cerrar Caja
(`cashclose`) y Entrega a Caja (`cashadd`).

## Lo comprobado (en `main`, `app/server/src/remittances.ts`)

- **Una caja por operador, moneda y día** (también en la base de datos). «Abierta hoy» es la de la fecha de hoy en
  República Dominicana (`currentCash`); una que quedó abierta de otro día no cuenta, y mientras siga abierta no se abre
  otra (`PREVIOUS_CASH_OPEN`).
- **`openRemittanceCash`**: un Cajero abre solo la suya (`remittances.cash.open`); un Cobrador no tiene ese permiso.
  - `CASH_EXISTS` si ya hay caja de hoy, abierta o cerrada.
  - `OPENING_FIXED` si hay un cierre anterior (`remittanceOpeningCarry`) y el monto no es ese. Un cierre distinto de cero
    no se cambia nunca; uno en cero, solo con `remittances.cash.opening.edit`, que un Cajero no tiene.
- **`closeRemittanceCash(id, contado, now, descargo)`**: el dueño o Administración. El contado tiene que ser exactamente
  el saldo esperado (`CASH_UNBALANCED`), y el descargo no puede pasar del contado (`DISCHARGE_TOO_HIGH`). No mira la
  fecha de la caja ni el permiso `remittances.cash.close`: el permiso lo mira la ruta.
- **`addRemittanceCash(id, {amount, note})`** («Entrega adicional»): quien puede abrir esa caja, con la caja abierta y
  de hoy. Es la única forma de meter dinero en una caja cuyo monto de apertura es fijo.
- **`cashBalance`**: `expected` es apertura más entregas más envíos, menos cancelaciones, entregas de envíos y retiros.
  El descargo no lo resta: solo baja lo que pasa a la apertura siguiente.
- **La web** distingue cuatro casos (`shared/remittances/cashNotice.ts`): abierta hoy; si no, cerrada hoy; si no, una
  abierta de un día anterior (la más antigua); si no, sin caja.
- **Rutas de la web y su permiso** (`access.ts`): `GET /api/envios/snapshot`; `POST /api/envios/cajas/abrir`
  (`cash.open`); `POST /api/envios/cajas/:id/cerrar` (`cash.close`); `POST /api/envios/cajas/:id/entregas`
  (`cash.open`). Las que escriben piden además `cash.view`.

## El registro de una caja

`idMoneda;idEstadoCaja;Fecha;MontoApertura;Saldo;MontoContado;MontoDescargo;MontoAperturaFijo;PuedeAbrir;PuedeCerrar`

Cada dato quiere decir una sola cosa y va vacío cuando no aplica.

| Dato | Qué es | Cuándo viene |
| --- | --- | --- |
| `idMoneda` | El número de la moneda. | Siempre. |
| `idEstadoCaja` | 0 sin abrir hoy, 1 abierta hoy, 2 cerrada hoy, 3 abierta de un día anterior. | Siempre. |
| `Fecha` | El día de la caja del registro (`YYYYMMDD`). Con el estado 0, hoy: el de la que se abriría. | Siempre. |
| `MontoApertura` | El efectivo con que se abrió esa caja. | Estados 1, 2 y 3. |
| `Saldo` | Lo que tiene que haber en la caja (`expected`). | Estados 1 y 3. |
| `MontoContado` | Lo contado al cerrarla. | Estado 2. |
| `MontoDescargo` | Lo descargado al cerrarla. | Estado 2. |
| `MontoAperturaFijo` | El monto con que hay que abrir (el cierre anterior). Vacío: se abre con cualquier monto. | Estado 0. |
| `PuedeAbrir` | 1 si el usuario tiene permiso para abrir su caja y entregarle efectivo. | Siempre. |
| `PuedeCerrar` | 1 si tiene permiso para cerrarla. | Siempre. |

- **Qué caja decide el estado**, con la prioridad de la web: la de hoy (1 o 2); si no hay, la más antigua que quedó
  abierta (3); si no, ninguna (0).
- **`MontoAperturaFijo`** viene cuando hay cierre anterior y ese cierre no es cero, o es cero y el usuario no tiene
  `remittances.cash.opening.edit`. Con un cierre en cero viene `0.00`, no vacío.
- Una función nueva en `remittances.ts`, `remittanceCashStanding(state, user, currency, now)`, devuelve el caso, su caja
  y el monto fijo. Las pruebas la atan a lo que hace `openRemittanceCash` en cada caso.
- Un `idEstadoCaja` que la aplicación no conozca se trata como «no se puede usar».

## Las peticiones

Las tres que escriben terminan con la caja que nombran: `idMoneda` y `Fecha`, los dos del registro de Estado de la
Caja. Lo pidió la segunda revisión (ver «Segunda revisión» al final):

- Una petición que llega tarde, por ejemplo al día siguiente, nunca trabaja sobre la caja de otro día.
- Si la aplicación deja un dato sin mandar y pone su `VersionApp`, la versión cae en la `Fecha` y la respuesta es `PIN`:
  nunca cae donde va un monto.

### Estado de la Caja: `/cyp_cash?idSesion`

- Responde `OK|FechayHora|Cajas`, con un registro por cada moneda del Listado de Monedas, en su orden. Son las cajas del
  propio usuario.
- Permiso: `GET /api/envios/snapshot` y `remittances.cash.view`.

### Abrir Caja: `/cyp_cashopen?idSesion|idOperacion|MontoApertura|idMoneda|Fecha`

- Siempre 5 datos. Abre la caja de hoy del propio usuario (`openRemittanceCash` con su `operatorId`). La `Fecha` tiene
  que ser la de hoy.
- Responde `OK|FechayHora|Caja`: el registro de esa moneda como queda (estado 1).
- Errores:
  - `ECI` (nuevo, «Estado de la Caja Incorrecto») si la caja no está sin abrir, o la `Fecha` no es la de hoy. El Dato es
    el `idEstadoCaja` de esa moneda ahora.
  - `MNC` si el monto tiene que ser otro. El Dato es el `MontoAperturaFijo`.
  - `PIN` con el dato que esté mal; `SPE` si no tiene permiso (un Cobrador).
- Permiso: `POST /api/envios/cajas/abrir` y `remittances.cash.open`.

### Cerrar Caja: `/cyp_cashclose?idSesion|idOperacion|MontoContado|MontoDescargo|idMoneda|Fecha`

- Siempre 6 datos. `MontoDescargo` va `0.00` si no descarga nada.
- `Fecha` es la de la caja, la que dio Estado de la Caja: una petición nunca cierra otra caja que la que nombra.
- Responde `OK|FechayHora|Caja`: el registro de esa moneda como queda. Tras cerrar la de hoy, estado 2; tras cerrar una
  de un día anterior, estado 0 con su `MontoAperturaFijo`.
- Errores:
  - `ECI` si el usuario no tiene una caja abierta de esa fecha en esa moneda (no la hay, o ya está cerrada). El Dato es
    el `idEstadoCaja` de esa moneda ahora.
  - `MNC` si el contado no es el saldo. El Dato es el Saldo.
  - `PIN` con `MontoDescargo` si el descargo pasa del contado.
- Permiso: `POST /api/envios/cajas/x/cerrar` y `remittances.cash.close`.

### Entrega a Caja: `/cyp_cashadd?idSesion|idOperacion|Monto|Nota|idMoneda|Fecha`

- Siempre 6 datos; la `Nota` puede ir vacía (hasta 500 caracteres). La `Fecha` tiene que ser la de la caja abierta hoy.
- Entrega efectivo a la caja abierta de hoy del propio usuario (`addRemittanceCash`).
- Responde `OK|FechayHora|Caja`, con el Saldo nuevo.
- Errores: `ECI` si esa caja no es la abierta hoy (el Dato es el `idEstadoCaja` de esa moneda); `MIN` si el monto es
  cero; `PIN`; `SPE`.
- Permiso: `POST /api/envios/cajas/x/entregas` y `remittances.cash.open`.

## Cómo se programan

- **`text-protocol.ts`**
  - `PROTOCOL_COMMANDS`, `PROTOCOL_PARAMETERS` y `REQUIRED` (1, 5, 6 y 6) con las cuatro.
  - `namedParameters`: número exacto de datos para `cashopen`, `cashclose` y `cashadd`, como ya hace con `send`.
  - `MESSAGES`: `ECI`.
- **`text-protocol-routes.ts`**
  - `ACCESS` con las cuatro (ruta equivalente y permiso de arriba).
  - `cash` se despacha con las de lectura; las otras tres, con `send` y `pay`.
  - Una sola función para las tres que escriben, con el orden común del plan. Su huella es
    `sha256(petición | idOperacion | código de la moneda | los demás datos)`; la moneda cuenta por su código, como en
    `send`. La fila de `idempotency` es propia de la caja (`cyp:usuario:cash:idOperacion`) y guarda la moneda y la
    caja; la petición repetida responde el registro de esa moneda como está en ese momento.
  - Los errores de la función se traducen alrededor de su llamada, como en `pay`:

    | Error de la función | Código | Dato |
    | --- | --- | --- |
    | `CASH_EXISTS`, `PREVIOUS_CASH_OPEN`, `CASH_CLOSED`, `CASH_NOT_OPEN` | `ECI` | el `idEstadoCaja` de esa moneda |
    | `OPENING_FIXED` | `MNC` | el `MontoAperturaFijo` |
    | `CASH_UNBALANCED` | `MNC` | el Saldo |
    | `DISCHARGE_TOO_HIGH` | `PIN` | `MontoDescargo` |

  - `cashclose` busca la caja por operador (el propio usuario), moneda y `Fecha`. `cashopen` y `cashadd` comprueban
    que la `Fecha` es la de la caja de hoy.
  - Trazas: `/cyp_cashopen`, `/cyp_cashclose` y `/cyp_cashadd`.
- **`remittances.ts`**: `remittanceCashStanding`, exportada. Las funciones de la caja no se tocan.
- **Sin migración.**

## El documento (0.15)

- Renombrar `Protocolo CYP 0.14.txt` a `0.15`, con su versión y fecha.
- Sección nueva **7- Caja de Remesas**, con 7.1 a 7.4, datos, errores, notas y ejemplos. Marcada como propuesta.
- Lo que deja de ser cierto:
  - «Cómo se hace un envío» y «Cómo se entrega un envío»: la caja ya se abre desde la aplicación.
  - Las notas de Registrar Envío y de Entregar Envío que dicen que la caja se abre en la central.
  - «No incluido en esta versión»: sale «Abrir y cerrar la Caja de Remesas»; entra «Retirar efectivo de la caja».
  - «Errores»: `ECI`; `MNC` y `OPD` también en la caja; la lista de lo que trae el Dato.
  - Índice, «Lo nuevo de esta versión», la pregunta 1 (los comandos) y el punto 13 (propuesta).
- Avisos de Cerrar Caja en el documento:
  - que la aplicación pida confirmación y que el usuario escriba lo que contó;
  - que una caja cerrada hoy no se vuelve a abrir hoy, y sin ella no se registra ni se entrega en esa moneda;
  - que en la central de pruebas solo Administración la reabre, y no si hubo descargo;
  - que un Cobrador puede cerrar su caja pero no abrirla.
- `docs/PROTOCOLO-TEXTO-PLANO.md` y `docs/API_CONTRACTS.md`, al día.

## Lo que cuesta

- **Cerrar por error** deja al usuario sin caja en esa moneda por ese día.
- **El Saldo viene en Estado de la Caja**, así que el contado exacto no impide cerrar sin contar. La web también lo
  muestra.
- **Entrega a Caja** deja que un Cajero se anote efectivo él mismo, como en la web.

## Pruebas

- **Estados:** los cuatro, por moneda, con sus datos; `MontoAperturaFijo` con cierre anterior distinto de cero, en cero
  y sin caja anterior; que cada estado coincide con lo que hace `openRemittanceCash`.
- **Abrir:** bien; después se puede registrar un envío; `ECI` 1, 2 y 3; `MNC` con el monto fijo; un Cobrador `SPE`; la
  misma petición repetida no abre otra; el mismo `idOperacion` con otros datos `OPD`; 3 y 5 datos `PIN`; `VersionApp`.
- **Cerrar:** bien la de hoy (después registrar da `CNA`); bien una de un día anterior (queda en estado 0 con su monto
  fijo); `MNC` con el Saldo; descargo de más; `Fecha` de otra caja `PIN`; ya cerrada por otro `ECI`; repetida; el
  descargo baja la apertura siguiente; un Cobrador cierra la suya.
- **Entrega a Caja:** bien (el Saldo sube); repetida no suma dos veces; cero `MIN`; sin caja `ECI`.
- **Permisos:** Supervisor y cliente; una cuenta personalizada sin `cash.close`.
- **Formato:** `withoutVersion` y `namedParameters` de las cuatro.
- **Generales:** `pnpm typecheck`, suite del servidor, `pnpm build:public`, y un recorrido contra PostgreSQL real:
  abrir, entregar a caja, registrar un envío, cerrar.
- **En la demo, con `cob`:** solo Estado de la Caja. No se abre ni se cierra nada.

## Segunda revisión

Un revisor nuevo (`egm-design`) leyó este archivo ya resuelto. Un bloqueante y ocho menores, todos aplicados:

- **Bloqueante:** una Entrega a Caja (o un Abrir Caja) que no llegó a la central y se repite otro día caía en la caja
  de ese otro día: el `idOperacion` solo protege una petición que sí llegó. **Resuelto:** las tres que escriben llevan
  la `Fecha` de la caja, y con otra `Fecha` responden `ECI` sin hacer nada.
- **Fila propia en `idempotency`** para las operaciones de la caja: un `idOperacion` gastado aquí no se responde en
  Registrar Envío como un envío ya registrado.
- **En una repetición, `OK` quiere decir que la operación ya se hizo una vez**; la aplicación mira siempre el
  `idEstadoCaja`. Va en el documento.
- **La `Nota` va antes de la moneda** en Entrega a Caja: ya no hay excepción con la `VersionApp`.
- **Cerrar Caja responde `ECI` también cuando no hay caja de esa `Fecha`**: para la aplicación el paso siguiente es el
  mismo, pedir Estado de la Caja.
- **El Saldo** también baja con los retiros hechos en la central. Va en el documento.
- **Lo que cuesta, añadido:** un Cobrador no abre ni entrega efectivo a su caja; una Entrega a Caja mal escrita no se
  deshace desde la aplicación; el descargo lo declara el propio usuario.
