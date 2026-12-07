# Protocolo de texto plano para la aplicación móvil (CYP 0.19)

Veintiuna peticiones `/cyp_*` que responden en texto plano, separadas por `|`, para que una aplicación móvil hecha por
otro equipo haga Envíos de Dinero contra CyP y los entregue. Orden de Rardiel del 2026-11-19: «Programalo y deja todo
listo».

- **El contrato** es [`protocolo-cyp/Protocolo CYP 0.19.txt`](<protocolo-cyp/Protocolo CYP 0.19.txt>): es el documento
  que se le envía a quien programa la aplicación. Si el servidor y ese documento no coinciden, hay un fallo: se
  arregla el servidor o se envía una versión nueva del documento, nunca se deja pasar. El documento describe solo
  lo que existe hoy: no cuenta lo que se cambió o se quitó. Lo nuevo desde la última versión que tiene esa persona
  (hoy, la 0.12: Rardiel dijo el 2026-11-27 «el último mensaje que le mandé fue este y el protocolo 0.12») va marcado
  con `(NUEVO)` y resumido en «Lo nuevo de esta versión». El historial por versión está en git y en los planes de `designs/`.
- **El plan** y su revisión están en `designs/2026-11-19-protocolo-texto-plano/`. La versión 0.2 (GET en todas las
  peticiones y `Vence`), en `designs/2026-11-20-protocolo-get-y-vence/`; la 0.3 (sin código de invitación), en
  `designs/2026-11-20-sin-invitacion/`; la 0.4 (`p=` y la versión de la aplicación), en
  `designs/2026-11-20-protocolo-p-y-version/`; el documento 0.4 limpio, con lo nuevo marcado, en
  `designs/2026-11-23-protocolo-04-limpio/`; la 0.5 (`idSesion` de 32 caracteres), en
  `designs/2026-11-23-sesion-corta/`; la 0.6 (teléfono y dirección en el listado e `idCliente` corto), en
  `designs/2026-11-24-clientes-telefono-id-corto/`; la 0.7 (entregar un envío: `pend` y `pay`), en
  `designs/2026-11-25-protocolo-entregar/`; la 0.8 (el `idCliente` como número e `idDestinatario` en `pend`), en
  `designs/2026-11-26-id-cliente-numero/`; y la 0.9 (búsqueda exacta, Monedas y Tasas), en
  `designs/2026-11-26-tasas-y-busqueda/`; la 0.10 (la identificación en el Listado de Clientes), en
  `designs/2026-11-26-listado-identificacion/`; la 0.11 (el `idMoneda` como número), en
  `designs/2026-11-26-moneda-numero/`; la 0.12 (`-1` en Tasas Vigentes), en `designs/2026-11-27-tasas-menos-uno/`; y la
  0.13 (pago con tarjeta y porcentajes), en `designs/2026-11-27-tarjeta-y-porcentajes/`; y la 0.14 (los porcentajes al
  iniciar sesión), en `designs/2026-11-27-porcentajes-inicio-sesion/`; y la 0.15 (la Caja de Remesas), la 0.16 (los
  datos del recibo y los envíos entregados), la 0.17 (cancelar un envío) y la 0.18 (crear un cliente), cuatro entregas
  que se adelantan a lo que la otra parte pedirá, en `designs/2026-12-01-protocolo-adelantado/`; y la 0.19 (el
  `idOperacion` deja de ser obligatorio, a petición de la otra parte), en `designs/2026-12-07-id-operacion-opcional/`. La 0.13 y las siguientes no le llegaron: el documento
  marca con `(NUEVO)` lo nuevo desde la 0.12.

## Dónde está cada cosa

| Archivo | Qué hace |
| --- | --- |
| `app/server/src/text-protocol.ts` | Leer una petición, escribir una respuesta, los códigos y sus mensajes. Sin Fastify. |
| `app/server/src/text-protocol-routes.ts` | Las peticiones. Cada una llama a la misma lógica de la API JSON. |
| `app/server/src/remittance-delivery-search.ts` | Los envíos pendientes que una cuenta puede entregar, con su búsqueda (`pend`). |
| `app/server/src/text-protocol-session.ts` | El `idSesion` de 32 caracteres: cifrar y descifrar el id de la sesión. |
| `app/server/src/app.ts` | `authenticate` y `signIn`, que usan por igual la web y el protocolo. |
| `app/server/test/text-protocol*.test.ts` | Cada ejemplo del documento y cada código de error. |

No hay reglas del negocio nuevas ni migración. Lo propio del protocolo es su `idCliente` (ver «Clientes») y, al entregar, el orden de las comprobaciones y el `idOperacion` (ver «Entregar»). El protocolo no aparece en `openapi.json` porque no es JSON.

## Cómo funciona

- **Rutas.** `POST|GET /cyp_login` (con su límite de 10 por minuto) y `POST|GET /cyp_:cmd` para lo demás. Un comando
  que no existe responde `PNE`. Viven en un complemento encapsulado de Fastify con su propio manejador de errores:
  todo sale con HTTP 200, `text/plain; charset=utf-8`, en una línea y sin salto final. El cuerpo de un POST se toma
  tal cual, venga con el `Content-Type` que venga.
- **GET o POST.** Desde la 0.2 todas las peticiones llegan por GET (los parámetros después del `?`, decodificados
  enteros y después partidos por `|`) o por POST. Una dirección de más de 8000 caracteres responde `PIN`
  (`MAX_ADDRESS_LENGTH`): más larga, Node o el proxy la rechazarían sin el formato del protocolo. **Excepción:**
  fuera del modo demo, Iniciar Sesión sigue siendo solo por POST (`passwordByGet`; ver «Antes de producción»).
- **`p=` y la versión de la aplicación (0.4).** La aplicación de la otra parte llama `…/cyp_login?p=Usuario|Clave|3.0`.
  `rawParameters` quita un `p=` literal y en minúscula justo después del `?` (solo en GET; un cuerpo que empiece
  por `p=` responde `PIN`). `withoutVersion` quita el último dato si tiene forma de versión
  (`/^\d{1,3}(\.\d{1,3}){1,2}$/`) **y** la petición ya tiene sus datos obligatorios (`REQUIRED`): así un importe
  al final (`100.00`) sigue siendo el importe y en `send` solo puede ser el dato 17. La central no usa la versión.
  En `login`, `Usuario|Clave|3.0` se lee de dos maneras (la clave con y sin el último dato) y entra con la que valga;
  solo se prueba la segunda si la primera dio `INVALID_CREDENTIALS`. Lo que eso cuesta, a sabiendas: un `Texto`
  que sea solo un número con punto y vaya el último se toma por la versión; `Modo`, `Pagina`, `Lado` o `idEstado`
  escritos `2.0` al final dejan de ser `PIN` y se toman por la versión; con 15 datos y la versión, `send` guarda la
  versión como `Nota`; y una `Nota` con un pipe sin limpiar que termine en `|2.5` pierde ese final.
- **`Vence`.** El inicio de sesión devuelve cuándo se vence la sesión: el final de su registro (`expiresAt`). No hay
  otro «8 horas» escrito en el protocolo.
- **`Porcentajes` al iniciar sesión (0.14).** La otra parte los pidió en el inicio de sesión; Rardiel, 2026-11-27: «Sí,
  hazlo como él lo pide». La respuesta trae una sexta parte, la misma de `fees` (`feesRecord`). Se llena si la cuenta
  pasa el permiso de `fees` como lo pregunta el despachador (por la ruta y por el nombre: `can()` acepta el nombre);
  si no, va `;;` (vacío, nunca `0.00`), justo cuando `fees` daría `SPE`. Así, el supervisor, que en la web ve los
  porcentajes (`commissions.view`) pero no cotiza, recibe `;;`. El estado se lee solo después de entrar y solo en ese
  caso. Una aplicación que exija 5 partes falla; el contrato admite partes de más desde la 0.2.
- **Caja de Remesas (0.15).** Rardiel, 2026-12-01, a la lista de lo que la otra parte pediría después: «Ok, hazlo todo
  totalmente, para estar un paso por delante». Nadie pidió estas peticiones; el documento las marca como propuesta.
  - **Cuatro peticiones**, siempre sobre la caja del propio usuario:
    - `cash` da un registro por moneda;
    - `cashopen`, `cashclose` y `cashadd` llaman a `openRemittanceCash`, `closeRemittanceCash` y `addRemittanceCash`,
      con los permisos de sus rutas de la web. `cashclose` pide `remittances.cash.close`, que la función no mira.
  - **El estado** sale de `remittanceCashStanding` (`remittances.ts`), con el orden de la web (`cashNotice.ts`): la caja
    de hoy; si no, la más antigua que quedó abierta; si no, ninguna, con el monto de apertura que la central fija. Las
    pruebas la atan a lo que hace `openRemittanceCash`.
  - **Las tres que escriben** llevan `idOperacion` (desde la 0.19, opcional) y un número fijo de datos (`FIXED_DATA`), y terminan con la caja
    que nombran: `idMoneda` y `Fecha`.
    - Una petición que llega tarde, por ejemplo al día siguiente, nunca trabaja sobre la caja de otro día: responde
      `ECI`.
    - Un dato omitido y la versión de la aplicación nunca caen donde va un monto: caen en la `Fecha`, y es `PIN`.
  - **La petición repetida con `idOperacion`** responde la caja como está en ese momento y no hace nada dos veces. Su fila de
    `idempotency` es propia (`cyp:usuario:cash:idOperacion`), aparte de las de los envíos, y guarda la caja que tocó.
  - **Un solo código nuevo, `ECI`**, con el `idEstadoCaja` de esa moneda en el Dato: la aplicación vuelve a pedir
    Estado de la Caja. Un monto que no es el que la central espera es `MNC`, con ese monto en el Dato.
- **Datos del Recibo y Envíos Entregados (0.16).** La segunda entrega adelantada; solo leen.
  - **`receipt`** responde el registro del envío, la empresa de su recibo y lo que los recibos de papel de la central
    llevan y el registro no trae (`Detalle`).
    - Lo pide quien ve ese envío por `canSeeOutgoing` o `canSeeReceipt`, con su estado real: nunca con
      `deliverableByReference`, que lo da por pendiente.
    - Sirve cualquiera de los dos permisos, `remittances.view` o `remittances.receipts`. Solo un rechazo hace probar
      el otro; cualquier otro fallo sale tal cual.
    - No trae nada del pago que el papel no imprima.
  - **La empresa** se elige como la elige la web (`remittanceReceipt`, en `shared/remittances/receipt.ts`, que el
    servidor no puede importar): los datos guardados en el envío, y los de hoy solo si el envío no tiene o están sin
    configurar y los de hoy sí. La regla está escrita otra vez en `issuerRecord`; una prueba la compara con la web.
  - **`paid`** lista los entregados que la cuenta ve en Entregas de dinero, por el día de la entrega. Comparte con
    `recs` las reglas de fechas (`dateRangeOf`).
- **Cancelar Envío (0.17).** La tercera entrega adelantada. `cancel` es un adaptador de `cancelRemittance`, la función
  de `POST /api/envios/:id/cancelar`, con su permiso (`remittances.cancel`).
  - **Siempre 7 datos** (`idSesion|idOperacion|NumEnvio|TotalAPagar|Motivo|ReferenciaDevolucion|DevolucionVerificada`):
    con efectivo los dos últimos van vacíos. Así un dato que falte, o la versión de la aplicación detrás, nunca cae en
    el `TotalAPagar`.
  - **El orden** es el de Entregar Envío, con una comprobación más antes del monto: solo el operador del envío
    (`sendingUserId`, que puede no ser quien lo registró) o Administración lo cancela (`EDO`). Va antes del monto para no
    confirmarle el total a quien no puede cancelarlo. El envío se busca como en `receipt` (`visibleByReference`), con su
    estado real: el que la cuenta no ve es `ENE`.
  - **El `TotalAPagar`** es lo que pagó el remitente (`totalPaidForTransfer`, con el recargo de tarjeta): si no es el
    de ese envío, `MNC`, y un `NumEnvio` mal escrito nunca cancela otro envío.
  - **La devolución.** Con efectivo sale de la Caja de Remesas del operador del envío. Con otra forma de pago la
    central no devuelve nada: anota la referencia y que el usuario dijo que ya se hizo. La caja se mira antes (`CNA`
    antes que `PNV`): una petición con los dos datos de la devolución vacíos responde `PNV` cuando el envío se puede
    cancelar, y la aplicación lo sabe antes de que el banco devuelva nada.
  - **La petición repetida con `idOperacion`** responde el registro del envío y no devuelve nada dos veces. Su fila de `idempotency` es
    propia (`cyp:usuario:cancel:idOperacion`), como la de la caja: el `OPD` de Registrar Envío sigue queriendo decir
    que ese envío ya se registró.
- **Crear un cliente (0.18).** La cuarta y última entrega adelantada.
  - **`routes`** da las rutas que la web ofrece para una ficha nueva (`remittanceClientRoutes`, la misma del snapshot).
  - **`newclient`** guarda un cliente sin ningún envío. La web solo lo guarda dentro de un envío; Rardiel lo aceptó para
    la aplicación el 2026-12-01: «Sí, que lo guarde antes (Recomendado)». Las reglas de la ficha son las de la web
    (`remittanceClientDraft` y `registerRemittanceClient`), con dos más, porque la aplicación no puede corregir una
    ficha: la identificación se compara solo por sus letras y números (la web solo quita espacios y guiones), y un
    código `INT…` o `CLI…` no es una identificación.
  - **Con la identificación de otro** no crea nada: `CYE` con el `idCliente` de la ficha activa, o `CIN` si todas las que
    la tienen están inactivas.
  - **La petición repetida con `idOperacion`** responde la ficha como está ahora (`CIN` si la inactivaron). Su fila de `idempotency` es
    propia (`cyp:usuario:client:idOperacion`) y guarda solo qué ficha es, ningún dato de la persona. La moneda cuenta por
    su código, y vacía es el peso.
- **Sesión.** Desde la 0.5, `idSesion` son 32 caracteres hexadecimales en mayúsculas: el `id` de su fila de
  `auth_sessions`, cifrado en un bloque AES-256 (`text-protocol-session.ts`). Ese `id` se ve en Administración y en las
  trazas, así que por sí solo no abre nada. La clave sale de `JWT_SECRET` y de `authVersion`: cambiar `JWT_SECRET`,
  `ADMIN_EMAIL` o `ADMIN_PASSWORD` cierra todas las sesiones del protocolo (`SNE`). Cada petición lo descifra, lee la
  fila y rehace la identidad con la `credentialVersion` actual; por eso `rotateCredentials` sube la versión y revoca
  las sesiones en un solo paso. Los `idSesion` largos de antes siguen valiendo hasta vencer. Cerrar Sesión solo
  comprueba la fila; las demás peticiones pasan por `authenticate`, la comprobación de toda petición de la web, con
  una ruta equivalente para los permisos: `POST /api/envios` para `clients`, `client`, `quote` y `send` (es `PuedeEnviar`) y `GET /api/envios`
  para `recs` (es `PuedeVerEnvios`); desde la 0.7, `GET /api/envios/recibos` para `pend` y `POST /api/envios/x/pagar`
  para `pay` (es `PuedeEntregar`). Después pide el permiso también por su nombre (`remittances.create`,
  `remittances.view`, `remittances.receipts` o `remittances.pay`; la tabla `ACCESS`), para que un cambio en la tabla de
  rutas de `access.ts` nunca deje abiertas estas peticiones. Desde la 0.9, `rates` pide lo mismo que Cotizar (la web ya le
  enseña a un Cajero las tasas vigentes en el resumen de remesas; `remittances.rates.view` es para la ventana que las
  registra y las lista todas), y `currencies` vale con cualquiera de `PuedeEnviar`, `PuedeVerEnvios` o `PuedeEntregar`
  (`CURRENCY_ACCESS`).
- **Un `idSesion` no sirve en la API JSON.** Puede viajar en una dirección (GET) y acabar en un registro. El corto no
  es un token, y `jwtVerify` lo rechaza con 401; a los largos de antes los rechaza el `preHandler` porque llevan
  `channel`. Al revés sí: un token de la web sirve en el protocolo.
- **Clientes (0.6 y 0.8).** El `idCliente` del protocolo es, desde la 0.8, el número de la identificación interna del
  cliente, como texto y sin ceros delante: `INT00000031` es `31` (lo pidió la otra parte el 2026-11-26: trabajan con un
  ID de cliente entero). La identificación interna la recibe todo cliente creado en la web; solo la genera la central,
  con una secuencia única y 8 cifras (`reserveClientIdentity`), y no cambia: en PostgreSQL la unicidad del texto la
  garantiza la migración 029. Por eso el número es único y siempre es un número para quien la tiene. `clientIds` arma
  una vez por petición el `idCliente` de **todos** los clientes; solo si dos tuvieran el mismo número (datos que hoy no
  pueden existir) sale la identificación interna entera. Un cliente sin ella conserva su `id`. `clientOf` resuelve lo
  que manda la aplicación: un número escrito como sale (sin ceros delante) es el único cliente con ese número; `INT` y
  cifras, por identificación interna; lo demás, por `id` (el `INT…` de la 0.6 y el largo de antes siguen entrando).
  Ninguna identificación interna nueva repite el `id` de un cliente ni tiene por número el `id` de uno (`taken`).
  Ningún camino crea clientes con un `id` de solo cifras. `MCL` se decide después
  del `idOperacion` y con los clientes ya resueltos. El Dato de `CNE`, `CIN` y `CFR` es el texto que llegó. La huella
  del `idOperacion` no se toca: repetir un envío con la otra forma del id es `OPD`. El Listado de Clientes trae además
  el teléfono que enseña la web (`phone || cellular`) y la dirección: lo pidió la otra parte el 2026-11-24. La búsqueda
  de la web sigue devolviendo solo ids. **En la demo pública**, cada arranque da identificación interna a los clientes
  que no la tengan (`assignMissingClientIdentities`), para que todos salgan con el número. Ojo: en la web, el
  formulario de clientes llama a la identificación interna «Identificación interna» y, al crear un cliente sin cédula,
  la copia en la cédula (`App.tsx`): la Identificacion de ese cliente puede valer `INT00000031`. En la demo no hay
  ninguno (2026-11-26).
- **`idOperacion`.** Se guarda en la tabla `idempotency` con la clave `cyp:{idUsuario}:{idOperacion}`. La huella es
  el SHA-256 de los parámetros ya decodificados, sin el `idSesion` ni la versión de la aplicación, carácter por carácter (lo mismo por GET que por POST, con `p=` o sin él). Misma huella: se devuelve el envío guardado, aunque
  haya cambiado una tasa o esté cerrada la caja. Otra huella: `OPD` con el `NumEnvio`. Solo se guarda cuando el envío
  se registró. No caduca. **El documento promete 7 días como mínimo:** si algún día se depura la tabla `idempotency`,
  las filas `cyp:` de menos de 7 días no se tocan. (La clave supone que ninguna cuenta tiene el id literal `cyp`.)
  **Desde la 0.19 es opcional** en las siete peticiones que escriben (la otra parte, 2026-12-07: «Póngalo que no tome
  en cuenta eso»). Vacío o de menos de 8 caracteres (el `999` que mandaba) no se toma en cuenta (`operationOf`): la
  petición va sin fila de `idempotency`. De 8 en adelante es una clave y tiene que tener su forma, o `PIN`: un id
  puesto a propósito nunca se descarta sin avisar. Sin clave, repetir hace esto: `send` registra otro envío y `cashadd`
  anota el efectivo otra vez; `pay` y `cancel` responden `OK` con el registro, sin mover la caja, solo si esa misma
  cuenta lo entregó o canceló **por el protocolo, sin clave, hace menos de 15 minutos** (`KEYLESS_REPEAT_MS`): esas dos
  dejan una fila propia por envío (`cyp:usuario:sin-clave:pay:idEnvio` o `…:cancel:idEnvio`), sin datos de nadie.
  Una entrega o cancelación hecha con clave, en la web, por otra cuenta o hace más tiempo es `ENP`, para que un `OK`
  nunca le diga a la aplicación que dé un dinero ya dado. `cashopen` y `cashclose`, `ECI` con el estado de ahora;
  `newclient`, `CYE` con el `idCliente`.
- **Entregar (0.7).** `pend` lista los envíos pendientes que la cuenta ve en Entregas de dinero (`canSeeReceipt`), de
  cualquier fecha, con búsqueda sobre la copia de los contactos guardada en el envío (`remittance-delivery-search.ts`).
  `pay` es un adaptador delante de `payRemittance`, la función de `POST /api/envios/:id/pagar`, con tres cosas suyas:
  (1) nombra el envío por su `NumEnvio` (`envio_reference`, única) y no por el `idEnvio`; (2) compara el
  `MontoARecibir` que manda la aplicación con `payoutOf` y responde `MNC` si no es el del envío; (3) lleva
  `idOperacion`, en la misma tabla y con la misma clave que `send`, con la huella precedida de `pay`: la misma petición
  repetida devuelve la respuesta guardada sin tocar la caja, y otro `idOperacion` sobre un envío ya entregado es `ENP`.
  `ENE` solo cuando el envío no existe o la cuenta no lo vería ni pendiente (`deliverableByReference`): así un Cajero
  que intenta entregar lo que otro ya entregó recibe `ENP` y no «no existe». **Orden:** sesión → permiso (`SPE`) →
  datos (`PIN`) → `idOperacion`, si viene (`OK` u `OPD`) → `ENE` → `MNC` → sin `idOperacion`, la misma entrega sin
  clave de hace menos de 15 minutos (`OK`) → `ENP` → `CFR` → `CNA` → `CSF`. La caja es la de quien
  entrega **en la moneda de destino**, abierta ese día y con fondos. El registro de un envío (el de `recs`, `pend` y
  `pay`) gana el dato 20: la identificación del destinatario guardada en el envío. Una entrega deja traza (`/cyp_pay`)
  y su evento `paid`; una repetición respondida con la respuesta guardada no deja nada.
- **Importes.** El texto `1500.00` es `150000` centavos. El servidor vuelve a cotizar al registrar y compara
  `TotalAPagar` y `MontoARecibir` con lo que mandó la aplicación; si no coinciden, `CCA`.
- **Orden de los errores al registrar:** datos mal escritos (`PIN`) → `idOperacion` ya usada, si viene → mismo cliente (`MCL`)
  → remitente (`CNE`, `CIN`, `CFR`) → destinatario (`CNE`, `CIN`) → tasa o monto (`TNE`, `MIN`) → cotización
  cambiada (`CCA`) → pago (`EIS`, `PNV`) → caja (`CNA`).
- **Lo que escribe el usuario** (`Texto`, `Referencia`, `Banco`, `Nota`): los caracteres de control y las marcas
  invisibles se cambian por un espacio antes de validar. Un salto de línea en cualquier parámetro es `PIN`.
- **Límites.** 120 peticiones por minuto y dirección, como toda la API. `/cyp_login` tiene su contador de 10, aparte
  del de `/api/auth/login`: entre las dos rutas son 20 peticiones de clave por minuto y dirección (hasta 30
  comprobaciones, porque un inicio de sesión con versión al final puede probar dos lecturas de la clave).

## La demo pública

Desde el 2026-11-20 la demo no pide código de invitación (orden de Rardiel; ver `DEMO-PUBLICA.md`). Hasta la versión
0.2 lo pedía en una cookie y, para las rutas `/cyp_*`, en la cabecera `X-CyP-Invitacion`. Una aplicación que siga
mandando esa cabecera no nota nada: no se mira. Las peticiones se protegen como en cualquier instalación: con el
inicio de sesión, sus 10 intentos por minuto y el límite general.

Una aplicación que corra dentro de un navegador o un WebView no podría leer las respuestas: CORS solo admite los
orígenes de CyP. El protocolo está pensado para una aplicación nativa.

## Códigos

| Lo que pasa en CyP | Código |
| --- | --- |
| `idSesion` que no se puede abrir o sin su fila; token que no se puede verificar | `SNE` |
| Token vencido, `SESSION_EXPIRED` | `SNA` |
| `INVALID_CREDENTIALS`; `ACCESS_REVOKED` al iniciar sesión | `UCI` |
| `COLLECTOR_INACTIVE`, `OPERATOR_INACTIVE` | `CBI` |
| `FORBIDDEN`, `PERMISSION_REQUIRED`, `ACCESS_REVOKED`, `OPERATOR_FORBIDDEN` | `SPE` |
| Parámetro que falta, sobra o está mal escrito; `MONEY_RANGE`, `INVALID_PAYMENT`; petición demasiado grande o que no se puede leer | `PIN` |
| Límite de peticiones (HTTP 429) | `DML` |
| Comando que no existe | `PNE` |
| `CLIENT_NOT_FOUND`; listado de clientes vacío | `CNE` |
| `CLIENT_INACTIVE` | `CIN` |
| Remitente fuera de la ruta del Cobrador; al entregar, el destinatario | `CFR` |
| `SAME_CLIENT` | `MCL` |
| `RATE_MISSING`; en `rates`, la moneda pedida no tiene tasa vigente | `TNE` |
| `AMOUNT_TOO_SMALL`, `INVALID_AMOUNT`; monto `0.00` | `MIN` |
| `QUOTE_CHANGED`; los importes no coinciden con la cotización | `CCA` |
| `CASH_NOT_OPEN` | `CNA` |
| `INSUFFICIENT_TENDERED` | `EIS` |
| `PAYMENT_NOT_VERIFIED` | `PNV` |
| Misma `idOperacion` con otros datos | `OPD` |
| Listado de recibos vacío; ningún envío por entregar | `RNE` |
| `TRANSFER_NOT_FOUND`; al entregar o al cancelar, el envío no existe o la cuenta no lo vería ni pendiente | `ENE` |
| `TRANSFER_NOT_PENDING`; al entregar o al cancelar, el envío ya está entregado o cancelado | `ENP` |
| Al crear un cliente, ya hay uno activo con esa identificación (en la web, `CLIENT_ALREADY_EXISTS`) | `CYE` |
| Al crear un cliente, los que tienen esa identificación están inactivos (en la web, `CLIENT_INACTIVE_EXISTS`) | `CIN` |
| Al cancelar, el envío está a nombre de otro usuario y quien pide no es Administración (en la web, `FORBIDDEN`) | `EDO` |
| Al cancelar un pago que no fue en efectivo, falta `DevolucionVerificada` = 1 | `PNV` |
| Al entregar, el `MontoARecibir` no es el del envío; al cancelar, el `TotalAPagar`; en la caja, `OPENING_FIXED` y `CASH_UNBALANCED` (el Dato es el monto que la central espera) | `MNC` |
| En la caja: `CASH_EXISTS`, `PREVIOUS_CASH_OPEN`, `CASH_CLOSED`, `CASH_NOT_OPEN`, o una `Fecha` que no es la de esa caja (el Dato es el `idEstadoCaja`) | `ECI` |
| `INSUFFICIENT_CASH` | `CSF` |
| Otra regla del negocio sin código propio (por ejemplo, de configuración) | `ORC`, con su mensaje |
| Cualquier otro fallo | `EIC`, con la referencia de soporte; la causa queda en el registro del servidor |

Una regla sin código propio va en `ORC` y no en `EIC` a propósito: `EIC` le dice a la aplicación que repita la
petición, y repetir no arregla una configuración. El Dato de un `PIN` es el nombre del parámetro, o `Parametros`
cuando lo que está mal es la petición entera.

## Lo que se sabe de la aplicación de la otra parte

Visto en una captura suya del 2026-11-20 y comprobado contra un servidor local, byte a byte:

- Llama por GET, con `p=` delante y un `3.0` al final, y el `|` sin codificar (pasa por Render sin problema).
- No se sabe qué es el `3.0` ni si lo manda en todas las peticiones; la central sirve en los dos casos.
- Su ejemplo (LSAN) dice que las respuestas son `Estado|FechayHora|Versión|Otros Datos`, pero ninguno de sus
  ejemplos trae la Versión, y las de CyP tampoco. **Si su aplicación lee mal el `idSesion`, es lo primero que hay
  que mirar:** puede estar esperando una Versión en el tercer lugar.
- Una letra con acento o un espacio **sin codificar** en la dirección no llegan al protocolo: Node responde 400.
  `%ED` (una í en Latin-1) responde `PIN`: los datos van en UTF-8. `+` es un signo de más, no un espacio.
  Comprobado también en la demo el 2026-11-23, con una sesión que no existe y la dirección escrita byte a byte: con
  el acento o el espacio sin codificar llega un 400 sin cuerpo (no llega al servidor de CyP); codificados, la
  petición llega (`SNE`). Por eso el documento dice que un 400 no se repite tal cual.
- El 2026-11-24 pidió el teléfono y la dirección en el Listado de Clientes y un `idCliente` más corto (0.6). El
  `idEnvio` y el `idUsuario` pueden seguir teniendo 36 caracteres: no los ha pedido y ninguna petición los recibe. Si
  algún día hay una petición sobre un envío, que use el `NumEnvio` (11 caracteres): así lo hace `pay`. Acortar el
  `idEnvio` más adelante dejaría las repeticiones ya guardadas con la forma vieja.
- El 2026-11-25 Rardiel contó que la otra parte, mientras prueba, pide «lo del procesamiento de pago vía url» para
  cuando llegue a ese punto; preguntado a cuál de los dos pagos que el contrato dejaba fuera se refería, Rardiel
  eligió «Pagarle al destinatario» (0.7). La otra parte no dio formato para esa petición: el de `pend` y `pay` lo puso
  CyP, y puede que pida cambios cuando lo vea.
- El 2026-11-26 Rardiel mandó un audio de la otra parte («Me dijeron esto»; transcrito por máquina en la laptop, no
  en este repositorio): trabajan con un ID de cliente entero y es lo que quieren mandar en las transacciones, no la
  identificación; y al mandar la identificación les llegan varios registros. Lo comprobado en la demo: en `cyp_clients`
  una cédula da siempre un cliente; en `cyp_pend`, la cédula de un destinatario da un registro por envío (en la demo,
  los 52 pendientes eran de 6 destinatarios). De ahí la 0.8: el `idCliente` como número e `idDestinatario` en `pend`.
  Después llegaron dos fotos suyas: la búsqueda era `cyp_clients` con `Texto` `0000` (de antes de la 0.8), y traía a
  todos porque `0000` está dentro de cada `INT000000xx`, que entraba en la búsqueda por trozos. De ahí la 0.9.
- **Entregar con el `idCliente` (0.8).** `cyp_pend` acepta un cuarto dato, `idDestinatario`, resuelto con `clientOf`:
  solo los envíos pendientes a ese cliente, y se combina con `Texto`; si no es de nadie, `CNE`. La repetición de `pay`
  (mismo `idOperacion` y datos) vuelve a armar el registro del envío, que no cambia, para que traiga el `idCliente` de
  hoy y no el texto guardado la primera vez.
- **Búsqueda exacta (0.9).** El Listado de Clientes del protocolo ya no usa la búsqueda de la web: `listRemittanceClients`
  con `protocolMatch` encuentra el cliente cuyo `idCliente` es el texto (resuelto con `clientOf`), cuyo código o cuya
  cédula (sin guiones) es el texto, o cuyo teléfono termina en él (7 cifras o más, `phoneEnds`); solo un texto con letras
  busca por trozos, en el nombre y el código. Envíos por Entregar (`pendingDeliveries`) sigue la misma regla con los
  números del envío y los datos del destinatario. **La búsqueda de la web no cambia**: con el mismo texto puede traer
  otros clientes (con `0000` sigue trayendo a todos).
- **Pago con tarjeta y porcentajes (0.13).** Rardiel, 2026-11-27: «Ok, hazlo entonces y deja todo listo».
  - **Registrar Envío** acepta `idForma_Pago` 2 con 19 datos: los 16 de siempre más `idTipoTarjeta` (1 crédito,
    2 débito), `Titular` y `Ultimos4`.
    - Con 17 o 18 datos, `PIN`. La `VersionApp` va de dato 17 o 20.
    - Las reglas son las de la web (`paymentAmounts`). El titular se valida tal como llega, con
      `isCardholderNameDraft`.
    - El `TotalAPagar` con crédito lleva el recargo (`cardPaymentCharge` con
      `quote.creditCardCommissionBps`), y la respuesta lo devuelve igual (`totalPaidForTransfer`).
    - La huella cuenta los datos de tarjeta solo si alguno trae algo: las huellas guardadas siguen valiendo.
  - **El archivo cifrado.** Si la central guarda tarjetas cifradas (`config.cardVault`), un pago que lo exigiría da
    `ORC`. Se comprueba después de buscar el `idOperacion`. La condición es una sola función, `cardArchiveApplies`
    (`payment.mjs`), que usan la web y el protocolo.
  - **El rechazo de la base de datos** a un pago con tarjeta (migración 052) da `ORC`, no `EIC`.
  - **Cotizar** suma al final `Por_RecargoTarjeta;RecargoTarjeta;TotalConTarjeta`.
  - **Petición nueva `fees`**, con los tres porcentajes de `getCommissionPolicy`. Se pide con el permiso de Cotizar.
- **`-1` en Tasas Vigentes (0.12).** La otra parte, el 2026-11-27: «Y es que su te mando un id de moneda -1», «Me
  devuelvas los valores de todas las monedas». En `rates`, `-1` exacto es lo mismo que vacío: todas las monedas con
  tasa vigente, nunca `TNE`. Va en `rates` y no en `currencyOf`, porque Cotizar y Registrar Envío necesitan una moneda
  (ahí `-1` sigue siendo `PIN`). En el ejemplo de LSAN, `-1` solo es un `idEstado` («Sin Cobrar»).
- **El `idMoneda` como número (0.11).** La otra parte, el 2026-11-26, con la respuesta de `currencies` delante: «No
  mandas el ID de la moneda». En LSAN `idMoneda` es un número («Si idMoneda no se especifica se asumirá 1 por
  defecto»). `CURRENCY_IDS` fija 1 = DOP, 2 = USD, 3 = EUR (decisión de Claude: la otra parte no ha dado los suyos; el
  contrato se lo pregunta en la 5). Sale el número en todo lo que el contrato llama `idMoneda…`: el Listado de Monedas
  (`idMoneda;Nombre;Codigo`, el código al final para no mover el Nombre), Tasas, Datos del Cliente, los datos 12 y 16
  de un envío y el Dato de `CNA` y `CSF`. Entra el número o el código (`CURRENCY_BY_ID` es un `Map`: «constructor» no
  es una moneda). El Dato de `TNE` es lo que llegó. La huella de Registrar Envío cuenta la moneda por su código: antes
  solo entraban códigos, así que las huellas guardadas siguen valiendo y `USD` o `2` es el mismo envío. **Una vez que
  la otra parte use los números, no se cambian:** un envío repetido entraría en otra moneda.
- **La identificación en el listado (0.10).** La otra parte lo pidió el 2026-11-26 con el formato exacto
  `ID CLIENTE;CODIGO;NOMBRE;IDENTIFICACION;TELEFONO;DIRECCION`: la Identificacion va en el cuarto lugar y el teléfono y
  la dirección se corren (no se añadió al final, como las otras veces, porque así lo pidió). `identityOf` deja vacía
  una identificación con forma de identificación interna: la web la copia en la cédula al crear un cliente sin cédula.
  Solo la del mismo cliente: otro texto con esa forma puede ser un documento real. Vale en el listado, en Datos del
  Cliente y en el dato 20 de un envío (comparada con la del destinatario).
- **Monedas y Tasas (0.9).** Las pidió la otra parte el 2026-11-26, separadas. `currencies` da las tres monedas con los
  nombres de `collector-assignments.ts`. `rates` sale de `ratesInForce` (`remittances.ts`), que usa `effectiveRate` con
  el día de negocio de Cotizar: lo que enseña es lo que usa Cotizar. Trae compra, venta, el día de la tasa (puede ser
  anterior) y cuándo se cambió; el peso, siempre. Con `idMoneda` y sin tasa, `TNE` con la moneda en el Dato (con `-1`, nunca). Las tasas
  son para mostrar: los importes salen de Cotizar.

## Antes de producción

Hoy esto solo corre en la central de pruebas, con datos ficticios. Antes de ponerlo con datos reales hay que decidir:

- **La clave por GET.** En un GET la clave viaja en la dirección. El servidor de CyP no escribe direcciones en ningún
  sitio (`Fastify({ logger: false })`, y las trazas guardan la ruta, no la dirección), pero el proxy de la plataforma
  y la red del usuario sí pueden guardarlas. Por eso `passwordByGet` es verdadero solo en modo demo. Según lo que
  responda la otra parte a la pregunta 4a del documento, las salidas son tres: que manden Iniciar Sesión por POST;
  que manden la clave en una cabecera; o aceptar la clave por GET sabiendo
  dónde queda. Es una decisión de Rardiel, no del código. Hay que tomarla antes de una central real: la aplicación
  de la otra parte entra por GET, y fuera del modo demo eso responde `PIN`.
- **Teléfonos y direcciones en el listado.** Desde la 0.6 el Listado de Clientes trae el teléfono y la dirección de
  hasta 100 clientes por petición; un Cobrador, con `Lado` 1, los de clientes de otras rutas. Los mismos usuarios ya
  podían pedirlos uno a uno, pero así se sacan cien veces más rápido, y en la web un Cajero no ve ninguna lista de
  clientes con esos datos. Antes de una central real hay que decidir si se queda así; una salida barata es dejarlos
  vacíos para un Cobrador cuando el cliente no es de su ruta.
- **Clientes sin identificación interna.** Desde la 0.8 el contrato dice que el `idCliente` es un número. Fuera de la
  demo, un cliente importado o anterior a la migración 029 saldría con su `id` de siempre, que puede ser largo y no ser
  un número: **antes de una central real hay que darles identificación interna a todos** (como hace la demo con
  `assignMissingClientIdentities`). Y si alguna vez se importan clientes, que la identificación interna la siga dando la
  central: dos con el mismo número (`INT00000031` e `INT000000031`) saldrían con la `INT` entera.
- **Datos de tarjeta por GET (0.13).** Por GET, el titular y los 4 últimos dígitos de una tarjeta viajan en la
  dirección y quedan en los registros de los servidores por donde pasan. El contrato recomienda POST. Antes de una
  central real, decidir si Registrar Envío con tarjeta se acepta solo por POST.
- **Tarjeta con el archivo cifrado (0.13).** Con `CARD_VAULT_ENABLED`, el crédito (y el débito con los 4 dígitos) no se
  puede registrar desde la aplicación: da `ORC`, porque el protocolo no recibe el número completo. Si en una central
  real hace falta, hay que decidir cómo. En `render.yaml` de la demo no está activado.
- **Cédulas en el listado.** Desde la 0.10 el Listado de Clientes trae la cédula o el pasaporte de hasta 100 clientes
  por petición, además de teléfonos y direcciones. Lo pidió la otra parte. Antes de una central real hay que decidir si
  se queda así (por ejemplo, solo cuando se busca un cliente concreto). Un Cobrador, con `Lado` 1, recibe también las
  de clientes de otras rutas.
- **Cédulas repetidas.** La base no impide que dos clientes tengan la misma cédula y el alta de la web no lo comprueba
  (solo el alta desde un envío). Con datos reales, buscar por una cédula puede traer varios clientes.
- **El `idSesion` en una dirección.** Vale 8 horas y no sirve en la API JSON, pero quien lo tenga puede registrar
  envíos con esa cuenta. Si se filtra uno, se cierra con `/cyp_logout?idSesion`. Antes de una central real hay que
  decidir si Registrar Envío queda solo por POST, si la sesión dura menos o vence por inactividad, y si el protocolo
  deja de aceptar tokens de la web (uno filtrado en una dirección abre toda la API).

- **Entregar por GET.** `pay` saca dinero de una caja, y la dirección de un GET queda en registros ajenos. No puede
  entregar dos veces, pero quien tenga un `idSesion` vivo puede dar por entregados los envíos pendientes que esa cuenta
  ve (un Cajero, todos los de la empresa), mientras su caja esté abierta y con fondos. No se lleva efectivo: inutiliza
  envíos y descuadra cajas. `MNC` no lo frena, porque `pend` da el `NumEnvio` y el importe. Dejar `pay` solo por POST
  tampoco lo cierra (el `idSesion` se filtra igual por el GET de un listado): la salida es sacar el `idSesion` de las
  direcciones o acortar la sesión, lo mismo que para Registrar Envío. `pay` no tiene límite propio: comparte el de 120
  por minuto.
- **La caja de quien entrega.** Para entregar hace falta la de ese día en la moneda de destino, con fondos; si quien
  entrega no la tiene, toda entrega responde `CNA` o `CSF`. Desde la 0.15 el usuario la abre y le entrega efectivo
  desde la aplicación, si tiene el permiso (un Cajero sí; a un Cobrador se la abren en la central).
- **La caja desde la aplicación (0.15).**
  - **Entrega a Caja** deja que un Cajero se anote efectivo él mismo, sin que nadie más lo confirme, igual que en la
    web. Con un `idSesion` robado se puede inflar el Saldo de una caja.
  - **Cerrar Caja** deja al usuario sin caja en esa moneda por ese día; solo la demo deja reabrirla, y solo a
    Administración.
  - **El Saldo viene en Estado de la Caja**, así que el contado exacto no obliga a contar.
  - **Un Cobrador no abre su caja ni le entrega efectivo** (no tiene el permiso): de la 0.15 solo le sirven Estado de
    la Caja y Cerrar Caja. Si los usuarios de la aplicación van a ser Cobradores, alguien les abre la caja en la central.
  - **Una Entrega a Caja mal escrita no se deshace desde la aplicación**, y lo que se descarga al cerrar lo declara el
    propio usuario, como en la web.
- **El recibo desde la aplicación (0.16).** La aplicación arma el recibo ella misma con los datos de `receipt`: si la
  central cambia su recibo, el de la aplicación no cambia solo. La regla de qué datos de la empresa van está escrita
  dos veces (web y servidor), y una prueba avisa si dejan de coincidir.
- **Cancelar desde la aplicación (0.17).**
  - **Una cancelación no se deshace**, y por GET deja el `idSesion` en la dirección, como Entregar Envío.
  - **Lo que no fue en efectivo lo devuelve el banco o la terminal**, y la central solo tiene la palabra del usuario
    de que ya se hizo y la referencia que escribió, igual que en la web.
  - **Hace falta abierta hoy la caja del operador del envío**, en la moneda en que pagó el remitente, también
    cuando el pago no fue en efectivo y de ella no sale nada: es la regla de la web.
  - **Entre la devolución del banco y la petición** otro usuario puede entregar el envío: la central responde `ENP` y
    el dinero ya se devolvió. Pasa igual en la web.
  - **Con un `idSesion` robado** se cancela cualquier envío pendiente de ese usuario (los que no fueron en efectivo, con
    una referencia inventada), y con el de Administración, los de todos. El dinero no sale de la central, pero baja lo
    que la caja espera.
- **Crear un cliente desde la aplicación (0.18).**
  - **Quedan clientes sin ningún envío.** Es lo que Rardiel aceptó. No hay forma de borrarlos, tampoco en la web: se
    inactivan.
  - **Con un `idSesion` robado** se pueden llenar los clientes de fichas falsas: el único freno es el límite de 120
    peticiones por minuto y dirección IP durante las 8 horas de la sesión.
  - **Por GET**, el nombre, la cédula, el teléfono y la dirección viajan en la dirección. El contrato recomienda POST.
  - **`CIN` dice el número de una ficha inactiva**, que la web no da (Listado de Clientes nunca muestra inactivas).
  - **Las fichas repetidas que ya haya** (la web no compara cédulas al crear un cliente en Clientes) siguen ahí: `CYE` da
    una de las activas.
- **Sin `idOperacion` (0.19).**
  - **Un envío que se repite porque no llegó la respuesta se registra dos veces**, y una Entrega a Caja repetida anota
    el efectivo dos veces. El contrato le dice a la aplicación que antes de repetir mire el Listado de Recibos o el
    Estado de la Caja, pero eso depende de que lo haga. La central no adivina repeticiones por los datos: dos envíos
    iguales seguidos pueden ser legítimos.
  - **Entregar y Cancelar sin clave**: si la misma cuenta repite por el protocolo, antes de 15 minutos, una entrega o
    una cancelación que hizo sin clave, recibe `OK` con el registro y la caja no se mueve. En esos 15 minutos la central
    no distingue esa repetición de otra petición de la misma cuenta sobre el mismo envío; el contrato le dice que, si
    ya dio el dinero con un `OK` anterior de ese envío, no lo dé otra vez. Pasados los 15 minutos, `ENP`: si la
    respuesta se perdió, el destinatario espera hasta que alguien mire Envíos Entregados o la central.
  - **Un valor fijo de 8 o más** en el lugar del `idOperacion` sí es una clave: el envío siguiente con otros datos da
    `OPD` y no se registra. El contrato dice que va vacío.
  - **Para recuperar la protección sin que la aplicación invente claves**, la central podría dar una (por ejemplo, al
    final de Cotizar) y la aplicación devolverla en Registrar Envío: es lo que la otra parte dijo («El ID es usted que
    tiene que devolvermelo a mi»). No se hizo: pidió que no se tome en cuenta, y la regla de hoy lo admite sin cambios.
- **Lo que no hay.** La aplicación no puede sacar efectivo de la caja sin cerrarla ni corregir o borrar la ficha de un
  cliente. Una entrega no se
  deshace (la central no tiene «anular una entrega»), y la central no guarda qué documento enseñó quien recibió. Si
  entre una página y otra de `pend` se entrega un envío, la página siguiente se salta una fila.

## Para probarlo a mano

Con el servidor local en modo demo (`pnpm dev`):

```bash
curl -s -X POST http://127.0.0.1:3001/cyp_login -H "Content-Type: text/plain; charset=utf-8" --data-binary "USUARIO|CLAVE"
```

En modo demo también vale por GET: `curl -s "http://127.0.0.1:3001/cyp_login?USUARIO|CLAVE"` (la clave, codificada
con `%`). La respuesta trae el `idSesion` en el tercer dato, `Vence` en el quinto y los porcentajes en el sexto. Con el `idSesion`:

```bash
curl -s "http://127.0.0.1:3001/cyp_quote?ID_SESION|2|1|100.00"
```

Para registrar un envío, ese usuario tiene que tener abierta su Caja de Remesas de hoy en la moneda de origen. Para
entregarlo (`/cyp_pend?ID_SESION` y `/cyp_pay?ID_SESION|ID_OPERACION|ENV00000001|5806.50`), la de la moneda de destino.
