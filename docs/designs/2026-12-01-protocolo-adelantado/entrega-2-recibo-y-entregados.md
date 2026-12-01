# Entrega 2 (protocolo 0.16): los datos del recibo y los envíos entregados

Detalle de la segunda entrega del plan `design_draft.md`. Escrito por Claude Code (Fable 5.2) el 2026-12-01. Dos
peticiones que solo leen: Datos del Recibo (`receipt`) y Envíos Entregados (`paid`). Sin migración.

## Lo comprobado (en el código, tras la entrega 1)

- **La web arma el recibo en el navegador** (`app/shared/remittances/receipt.ts`, `remittanceReceipt`), con la fila del
  envío. El servidor no puede importar ese archivo (es `.ts` fuera de `src`, con código de navegador).
- **Lo que imprime el recibo de quien envía** («RECIBO DE ENVIO»): Fecha, Envío, Cód. Operación, Remitente, Código del
  Cliente, Destinatario, Teléfono, Dirección, Monto a enviar, Total pagado por el remitente, Cargo de entrega (solo si es
  mayor que cero, en la moneda de destino), Recibe el destinatario, Forma pago del remitente (TC, TD, Tarjeta o el
  nombre de la forma), la cancelación si la hay (fecha, motivo y referencia de la devolución), «Recibido por» con una
  línea para firmar y «Registrado por».
- **El de quien recibe** («RECIBO DE RECEPCIÓN») es el mismo sin Código del Cliente, Total pagado por el remitente ni
  Forma pago del remitente.
- **La cabecera** lleva el nombre de la empresa (vacío si es «Cobros y Pagos»), el eslogan, la dirección y
  «Tel. X / RNC: Y»; el pie, «Nota: …». El correo no se imprime.
- **Los datos de la empresa** van guardados en cada envío (`receiptIssuer`). La web usa los guardados si existen y
  están configurados, o si los de hoy (`remittanceReceiptIssuer`) tampoco lo están. En cualquier otro caso, y siempre
  que el envío no tenga datos guardados, usa los de hoy. «Sin configurar» es nombre genérico y sin eslogan, dirección,
  teléfono ni RNC. La nota del pie es la guardada en el envío; si no hay, la de los datos elegidos; si no, el texto por
  defecto.
- **«Registrado por»** es el nombre de la cuenta `registeredBy`. La web lo saca de los nombres visibles
  (`systemOperators` más las cuentas) y nunca imprime un id.
- **El formato de Haití** lo decide la estación desde la que se imprime; la aplicación no es una estación.
- **El registro de 20 datos** (`receiptOf`) ya trae casi todo. Le faltan: el código del remitente, la dirección del
  destinatario, el cargo de entrega, el tipo de tarjeta, quién lo registró y los tres datos de la cancelación.
- **Quién ve un envío:** `canSeeOutgoing` (un Cajero, aquellos de los que es el operador, `sendingUserId`) o
  `canSeeReceipt` (un Cajero, los pendientes y los que entregó él). La ventana de la web deja imprimir cualquiera de los dos recibos de un envío que se ve.
- **`recs`** tenía sus reglas de fechas dentro de la función (hoy por defecto, 31 días como máximo).
- **Un envío entregado** tiene `status` `paid` y `paidAt`; solo `payRemittance` lo pone.

## Las peticiones

### Datos del Recibo: `/cyp_receipt?idSesion|NumEnvio`

- Responde `OK|FechayHora|Envio|Empresa|Detalle`.
- **`Envio`**: el registro de 20 datos de siempre.
- **`Empresa`**: `Nombre;Eslogan;Direccion;Telefono;RNC;NotaPie`, con la regla de la web de arriba. El `Nombre` va
  vacío si es el genérico. La `NotaPie` va sin un «Nota:» delante. El logo y el correo no vienen.
- **`Detalle`**: `CodigoRemitente;DireccionDestinatario;CargoEntrega;idTipoTarjeta;RegistradoPor;Fecha_Cancelacion;MotivoCancelacion;ReferenciaDevolucion`.

  | Dato | De dónde sale | Cuando no hay |
  | --- | --- | --- |
  | `CodigoRemitente` | `senderContact.code` | vacío |
  | `DireccionDestinatario` | `recipientContact.address` | vacío |
  | `CargoEntrega` | `calculation.deliveryCommissionAmount`, en la moneda de destino | `0.00` |
  | `idTipoTarjeta` | 1 crédito, 2 débito | vacío (no es tarjeta, o no se anotó el tipo) |
  | `RegistradoPor` | el nombre de la cuenta `registeredBy` | vacío |
  | `Fecha_Cancelacion` | `cancelledAt`, con 14 cifras | vacío |
  | `MotivoCancelacion` | `cancelReason` | vacío |
  | `ReferenciaDevolucion` | `refund.reference` | vacío |

- **Quién la pide:** quien ve ese envío por `canSeeOutgoing` o por `canSeeReceipt`. Si no lo ve o no existe, `ENE` con
  el `NumEnvio`.
- **Permiso:** `remittances.view` o `remittances.receipts`, con sus rutas (`GET /api/envios` y
  `GET /api/envios/recibos`), probando las dos como hace Listado de Monedas. No entra en la tabla `ACCESS`.
- `NumEnvio` mal escrito, `PIN`.
- No trae ningún dato del pago que el recibo de papel no imprima: ni la referencia, ni el banco, ni el titular ni los
  4 dígitos de la tarjeta.

### Envíos Entregados: `/cyp_paid?idSesion[|FechaInicial[|FechaFinal[|Pagina]]]`

- Los envíos ya entregados que el usuario ve en Entregas de dinero (`canSeeReceipt`): un Cajero, los que entregó él;
  Administración y un Supervisor, todos; un Cobrador, los de destinatarios de su ruta, los entregue quien los entregue.
- Una fila pagada sin su fecha (hoy no se escribe ninguna así) se deja fuera, en vez de hacer fallar la lista.
- Las fechas son las de la entrega (`paidAt`, en el día de República Dominicana), con las reglas de `recs`: hoy por
  defecto, la final igual a la inicial si no viene, 31 días como máximo.
- Responde `OK|FechayHora|HayMas|Envios`, con el registro de 20 datos, los entregados más recientes primero y, con la
  misma fecha de entrega, el envío más nuevo primero.
- Sin ninguno, `RNE` con «No hay envíos entregados que mostrar».
- Permiso: el de Envíos por Entregar (`GET /api/envios/recibos` y `remittances.receipts`).

## Cómo se programan

- **`text-protocol.ts`**: `receipt` y `paid` en `PROTOCOL_COMMANDS`, `PROTOCOL_PARAMETERS` y `REQUIRED` (2 y 1).
- **`text-protocol-routes.ts`**
  - Las reglas de fechas de `recs` pasan a una función que usan `recs` y `paid`.
  - `paid` entra en `ACCESS`. `receipt` no: se despacha antes, con su comprobación de dos permisos.
  - La regla de los datos de la empresa se escribe en el servidor (`issuerRecord`), y una prueba la compara con
    `remittanceReceipt` de la web, que las pruebas del servidor sí pueden importar.
  - El nombre de quien registró sale de `deps.systemOperators` más `state.accounts`.
- **`remittances.ts`**: nada, salvo exportar lo que haga falta.

## El documento (0.16)

- Renombrar el contrato a `0.16`.
- **4.2 Datos del Recibo** y **5.3 Envíos Entregados**, marcadas como propuesta (el punto 13 pasa a nombrar también
  estas dos).
- En 4.2, cómo imprime la central cada recibo, con sus textos fijos, para que la aplicación pueda hacerlo igual: los
  dos títulos, el orden de las líneas, «Tel. … / RNC: …», TC y TD, «Recibido por» con su línea, «Registrado por» y
  «Nota: …».
- En 4.2, un aviso: en los textos libres (dirección, eslogan, nota, motivo), `|`, `!`, `;`, `@` y los saltos de línea
  llegan como espacios.
- Lo que deja de ser cierto: «No incluido» (salen el recibo y los entregados), la nota de Entregar Envío que dice que
  un Cajero ya no ve el envío que entregó, el índice, «Lo nuevo» y la pregunta 1.
- `docs/PROTOCOLO-TEXTO-PLANO.md` y `docs/API_CONTRACTS.md`, al día.

## Lo que cuesta

- **Datos personales:** Datos del Recibo trae la dirección del destinatario y el código del remitente, como el recibo
  de la web. Los ve quien ya ve ese envío.
- **La regla de la empresa queda escrita dos veces**, en la web y en el servidor. La prueba que las compara es lo que
  avisa si una cambia.
- **La aplicación arma el recibo ella misma:** si la central cambia su recibo, el de la aplicación no cambia solo.

## Pruebas

- **Recibo:**
  - los tres grupos de un envío en efectivo, y que no trae la referencia ni el banco;
  - con tarjeta de crédito y de débito (`idTipoTarjeta`);
  - con cargo de entrega y sin él;
  - cancelado, con su fecha, motivo y referencia de devolución;
  - quién lo ve: quien lo registró, quien lo entregó, cualquiera mientras está pendiente; un Cajero ajeno después de
    entregado, `ENE`; una cuenta con solo `remittances.receipts`; un cliente, `SPE`;
  - la empresa: guardada y configurada; guardada sin configurar y la de hoy configurada; las dos sin configurar; la
    nota del pie; el nombre genérico vacío; comparado con `remittanceReceipt`;
  - «Registrado por» con una cuenta del sistema y con una cuenta que ya no existe (vacío);
  - `NumEnvio` mal escrito y de más datos, `PIN`.
- **Entregados:** solo los pagados que el usuario ve; por el día de la entrega y no el del envío; el orden; páginas;
  `RNE`; las fechas mal escritas y el tope de 31 días; Supervisor los ve todos; un cliente, `SPE`.
- **Formato:** `withoutVersion` y `namedParameters` de las dos.
- **Generales:** `pnpm typecheck`, suite del servidor, `pnpm build:public`. En la demo, con `cob`: `paid` y `receipt` de
  un envío que él ve, solo leyendo.

## Revisión

Un revisor nuevo (`egm-codebase-details`) comparó este archivo con el código. El diseño no da nada que la web no dé ya.
Un bloqueante de texto y menores, todos aplicados:

- **Bloqueante (solo texto):** la regla de la empresa no decía que un envío sin datos guardados usa siempre los de
  hoy. Corregido arriba; el código ya lo hacía.
- **Solo un rechazo hace probar el otro permiso** en Datos del Recibo: cualquier otro fallo ya no se esconde como `SPE`.
- **El texto por defecto del pie** tiene una sola copia en el servidor (`DEFAULT_RECEIPT_FOOTER`, en `remittances.ts`).
- **Los datos de la empresa van recortados**, como los imprime la web.
- **«Registrado por»** llega vacío cuando la cuenta no aparece; la web imprime una raya. La web cae además en el nombre
  del gestor guardado en el envío, que no se trae: solo lo ve quien tiene el permiso de comisiones.
- **El documento** lleva los textos fijos que faltaban: fechas, importes, «No registrado», los títulos «Importes del
  envío» y «Cancelación», y que la `Pagina` es el cuarto dato en Envíos Entregados.
- **Pruebas añadidas:** un Cobrador; una fila antigua sin contactos, pago ni cálculo; una tarjeta sin tipo; separadores
  y saltos de línea en un texto; una nota que es solo «Nota:»; quien registró distinto del operador; una cuenta con solo
  el permiso de entregas en Envíos Entregados.
- **No aplicado:** el mismo defecto de esconder fallos como `SPE` está en Listado de Monedas, que es de antes; no se
  toca en esta entrega.
