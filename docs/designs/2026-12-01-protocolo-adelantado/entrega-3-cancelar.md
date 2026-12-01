# Entrega 3 (protocolo 0.17): cancelar un envío desde la aplicación

Detalle de la tercera entrega del plan `design_draft.md`. Escrito por Claude Code (Fable 5.2) el 2026-12-01. Una
petición, Cancelar Envío (`cancel`). Es la que más riesgo tiene: devuelve dinero. Sin migración.

## Lo comprobado (en el código, tras la entrega 2)

- **`cancelRemittance(state, user, id, reason, now, refundInput)`** (`remittances.ts`), en este orden:
  1. el envío tiene que verse (`canSeeOutgoing` o `canSeeReceipt`) y estar pendiente (`TRANSFER_NOT_FOUND`,
     `TRANSFER_NOT_PENDING`);
  2. solo el operador del envío (`sendingUserId`) o Administración (`FORBIDDEN`);
  3. un motivo de hasta 500 caracteres (`REASON_REQUIRED`);
  4. si el pago no fue en efectivo, la referencia de la devolución y que esté verificada (`REFUND_NOT_VERIFIED`); si
     fue en efectivo, no admite datos de devolución (`INVALID_PAYMENT`);
  5. la caja de hoy del operador del envío, en la moneda de origen, abierta (`CASH_NOT_OPEN`), también cuando el pago
     no fue en efectivo;
  6. fondos en esa caja para devolver (`INSUFFICIENT_CASH`). Con efectivo sale de la caja el total del envío; si no,
     nada.
- **Lo que se le devuelve al remitente** es lo que pagó en total (`totalPaidForTransfer`, con el recargo de tarjeta):
  es lo que la web le dice al operador que devuelva, y el dato 15 del registro.
- **La ruta de la web** es `POST /api/envios/:id/cancelar`, con `remittances.cancel` (y `remittances.view`). Lo tienen
  Administración, un Cajero y un Cobrador; un Supervisor, no.
- **`protocolErrorOf`** convertiría hoy `INVALID_PAYMENT` en `PIN` con `idForma_Pago`, un dato que esta petición no
  tiene, y `REASON_REQUIRED` y `REFUND_NOT_VERIFIED` en `ORC`. Los mensajes fijos de `MNC` y `CSF` hablan de entregas.
- **`pay`** ya resuelve lo mismo para Entregar Envío: `idOperacion`, el envío por su `NumEnvio`
  (`deliverableByReference`), el monto como seguro (`MNC`) y la respuesta repetida.

## La petición

`/cyp_cancel?idSesion|idOperacion|NumEnvio|TotalAPagar|Motivo|ReferenciaDevolucion|DevolucionVerificada`

- **Siempre 7 datos** (6 pipes). Con un pago en efectivo, los dos últimos van vacíos.
- Responde `OK|FechayHora|Envio`: el registro de 20 datos, con el `idEstado` en 2.

| Dato | Qué es | Reglas |
| --- | --- | --- |
| `idOperacion` | Como en Registrar Envío y Entregar Envío. | 8 a 64 caracteres. |
| `NumEnvio` | El envío. | `ENV` y 8 cifras. |
| `TotalAPagar` | Lo que pagó el remitente (dato 15 del registro): lo que se le devuelve. | Importe. Si no es el de ese envío, `MNC`. |
| `Motivo` | Por qué se cancela. | Obligatorio, hasta 500 caracteres. |
| `ReferenciaDevolucion` | El comprobante de la devolución al remitente, si no pagó en efectivo. | Hasta 160 caracteres. Vacía con efectivo. |
| `DevolucionVerificada` | 1 si el usuario confirmó que la devolución ya se hizo. | Vacío, 0 o 1. Vacío con efectivo. |

### El orden de las comprobaciones

1. La sesión y el permiso (`SNE`, `SNA`, `SPE`).
2. Que los datos vengan bien escritos (`PIN`).
3. El `idOperacion`: la misma petición repetida devuelve el registro del envío; con otros datos, `OPD` con el `NumEnvio`
   que se había tocado con ese `idOperacion`.
4. Que el envío exista y el usuario lo vea con su estado real (`ENE`, con el `NumEnvio`).
5. Que esté a su nombre: `EDO` (nuevo, «Envío De Otro») si no es el operador del envío (`sendingUserId`, que puede no
   ser quien lo registró) ni Administración. Va antes del monto, para no confirmarle el total a quien no puede
   cancelarlo. El Dato es el `NumEnvio`.
6. El monto (`MNC`, con el `NumEnvio`).
7. Que siga pendiente (`ENP`, con su `idEstado`).
8. Con efectivo, los datos de la devolución vacíos: si viene alguno de los dos, `PIN` con ese dato.
9. La caja del operador del envío en la moneda de origen, abierta hoy: `CNA`, con el `idMoneda` en el Dato.
10. Con otra forma de pago, la devolución: sin el 1, `PNV`; con el 1 y sin referencia, `PIN` con `ReferenciaDevolucion`.
    Va después de la caja para que la aplicación pueda preguntar, con los dos datos vacíos, si el envío se puede cancelar
    antes de que el banco devuelva nada (`PNV` es que sí).
11. Con efectivo, los fondos de esa caja: `CSF`, con el `idMoneda` en el Dato.

### Cómo se programa

- **`text-protocol.ts`**: `cancel` en `PROTOCOL_COMMANDS`, `PROTOCOL_PARAMETERS`, `REQUIRED` (7) y `FIXED_DATA`; el
  mensaje de `EDO`.
- **`text-protocol-routes.ts`**
  - `ACCESS.cancel`: `POST /api/envios/x/cancelar` y `remittances.cancel`.
  - El molde de `pay`: huella `sha256("cancel" | los datos menos la sesión)` y, en la repetición, el registro vuelto a
    armar. La fila de `idempotency` es propia (`cyp:usuario:cancel:idOperacion`), como la de la caja, con `transferId`,
    `envioReference` y el registro.
  - El envío se busca como en `receipt` (`visibleByReference`, compartida), con su estado real.
  - A `cancelRemittance` se le pasa la devolución solo cuando el pago no fue en efectivo; así nunca llega a
    `INVALID_PAYMENT`.
  - Alrededor de la llamada, `CASH_NOT_OPEN` y `INSUFFICIENT_CASH` salen como `CNA` y `CSF` con su mensaje y su moneda;
    `PNV` se comprueba antes de llamarla.
  - Traza `/cyp_cancel`.
- **`remittances.ts`**: solo exportar `currentCash`.

## El documento (0.17)

- Renombrar el contrato a `0.17`.
- **3.3 Cancelar Envío**, marcada como propuesta (el punto 13 la nombra).
- Avisos de 3.3:
  - cancelar no se deshace: confirmación en pantalla;
  - con efectivo, el dinero se le devuelve al remitente solo con un OK y sale de la caja del operador del envío, que
    tiene que estar abierta hoy, también cuando el pago no fue en efectivo;
  - con otra forma de pago, la central no hace la devolución: preguntar primero, devolver, y después confirmar;
  - el Administrador cancela envíos de otros, pero la caja es la del operador del envío, que puede no ser quien lo
    registró.
- Lo que deja de ser cierto: «No incluido» (sale cancelar), «Errores» (`EDO`; `MNC`, `PNV`, `CNA`, `CSF`, `ENE`, `ENP`
  y `OPD` también al cancelar), el índice, «Lo nuevo», la pregunta 1 y dónde se dice qué peticiones se repiten con el
  mismo `idOperacion`.
- `docs/PROTOCOLO-TEXTO-PLANO.md` y `docs/API_CONTRACTS.md`, al día.

## Lo que cuesta

- **Una cancelación no se deshace.** Con un `idSesion` robado se pueden cancelar los envíos pendientes de ese usuario, y
  con el de Administración los de todos; con efectivo, el descuadre queda en la caja. Es lo mismo que ya pasa con Entregar Envío.
- **El `TotalAPagar` es un seguro débil:** varios envíos de un mismo usuario pueden tener el mismo total. Evita
  cancelar otro envío por un `NumEnvio` mal escrito, no por elegir mal en una lista.
- **Con un pago que no fue en efectivo**, la central se fía de lo que dice el usuario: que la devolución ya se hizo.
  Igual que la web.

## Pruebas

- **Efectivo:** se cancela, el dinero sale de la caja, el registro queda en estado 2 con su motivo; la misma petición
  repetida no devuelve dos veces; otro `idOperacion`, `ENP` 2; el mismo con otros datos, `OPD`.
- **`idOperacion` cruzado:** el de un envío o de una entrega no choca con el de una cancelación, en ningún sentido. Un
  intento rechazado deja libre su `idOperacion`.
- **Transferencia:** con los dos datos vacíos, `PNV`; con el 1 y sin referencia, `PIN`; con referencia y sin el 1, `PNV`;
  con las dos, se cancela, la referencia queda guardada y la caja no se mueve.
- **A la vez:** dos veces la misma petición, y una cancelación con una entrega: un solo ganador. La repetición con la caja
  ya cerrada, `OK`.
- **A nombre de otro:** un envío que Administración registró a nombre de un Cajero lo cancela ese Cajero. Uno ajeno ya
  entregado, `ENE`. Uno antiguo sin forma de pago, como efectivo.
- **Tarjeta de crédito con recargo:** con el total sin recargo, `MNC`; con el total con recargo, se cancela.
- **De otro:** `EDO`, también con el total equivocado; Administración sí cancela el de otro.
- **Estados:** entregado, `ENP` 1; no existe, `ENE`.
- **Caja:** cerrada, `CNA` con la moneda, también con un pago que no fue en efectivo; sin fondos, `CSF`.
- **Datos:** `Motivo` vacío y de 501 caracteres; datos de devolución con efectivo; `DevolucionVerificada` 2; 6 y 8
  datos; `VersionApp`.
- **Permisos:** un Supervisor y una cuenta personalizada sin `remittances.cancel`, `SPE`; un Cobrador cancela lo suyo.
- **Generales:** `pnpm typecheck`, suite del servidor, `pnpm build:public` y un recorrido contra PostgreSQL real
  (registrar, cancelar, repetir). En la demo, con `cob`, solo peticiones que no cambian nada (un envío que no existe).

## Revisión

Un revisor nuevo (`egm-codebase-details`), el 2026-12-01, sobre este detalle, el código y el contrato ya escritos. **Sin
bloqueantes:** no vio forma de cancelar ni de devolver dos veces (transacción exclusiva, índice único por envío y
disparador en la base), ni un permiso que la web no dé. Tres mayores y seis menores:

| Hallazgo | Qué se hizo |
| --- | --- |
| **Mayor.** «Quien registró el envío» no es la regla: manda `sendingUserId`, y Administración puede registrar a nombre de otro. | Textos del contrato, de los mensajes y de los documentos: «el usuario a cuyo nombre está el envío». Nota 6 en 3.3 y prueba. |
| **Mayor.** El contrato no decía cuándo se entrega el dinero ni qué hacer tras un `ER`; con otra forma de pago había que devolver antes de saber si la caja estaba abierta. | Notas 3 y 4 de 3.3. En el código, la caja (`CNA`) va antes de `PNV`: se puede preguntar sin haber devuelto. |
| **Mayor.** `deliverableByReference` daba por visible cualquier envío a un Cajero: ante uno ajeno ya entregado respondía `EDO`, y la web dice que no existe. | Se busca con el estado real (`visibleByReference`, la de `receipt`): `ENE`. Prueba. |
| `EIC` no nombraba Cancelar. | Corregido en Errores y en `idOperacion` de 3.3. |
| El `OPD` de Registrar Envío dice «ya quedó registrado»: falso si el `idOperacion` fue de una cancelación. | Fila de `idempotency` propia, como la caja: no chocan. |
| La línea «una de las dos peticiones que mueven dinero» ya era falsa. | Corregida. |
| `idForma_Pago` vacío (envío antiguo) cuenta como efectivo y no se decía. | Nota 3 y prueba. |
| Un `idSesion` robado no solo cancela los de efectivo. | Corregido en este detalle y en «Antes de producción». |
| Textos viejos (orden en el plan, «once peticiones»). | Corregidos. `MONEY_RANGE`, que saldría como `PIN` con `Monto`, se deja: es lo mismo que en Entregar Envío y muy improbable. |
