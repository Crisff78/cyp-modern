# Protocolo 0.19: el `idOperacion` deja de ser obligatorio

Fecha: 2026-12-07. Autor del plan: Claude Code (claude-opus-5-5). Estado: plan para revisión EGM.

## De dónde sale

La otra parte probó Registrar Envío en la demo con `idOperacion` `999` y recibió `PIN` (pide de 8 a 64 letras,
números o guiones). Se le explicó la regla y respondió por WhatsApp, reenviado por Rardiel el 2026-12-07 con «Él me
dijo esto»:

> «Eso no debería llevar ahi» · «El ID es usted que tiene que devolvermelo a mi» · «Póngalo que no tome en cuenta eso»
> · «Cuando haga el cambio me hace saber» · «Para ver si avanzamos por que mayo me estaba preguntando»

El contrato ya se lo preguntaba (punto 12 de «Por confirmar»: «idOperacion: en LSAN no existe. ¿Puede su aplicación
generarlo, guardarlo y repetirlo cuando no llegue la respuesta?»). Esta es su respuesta: no.

Lectura de Claude (deducción, sin confirmar con él): confunde el `idOperacion` (una clave que inventa la aplicación
para que una repetición no registre dos veces) con el id del envío, que la central ya le devuelve (`idEnvio` y
`NumEnvio` en la respuesta). Pide que la central no lo tome en cuenta.

## Qué se cambia

1. **Regla nueva, en las siete peticiones que escriben** (`send`, `pay`, `cancel`, `cashopen`, `cashclose`, `cashadd`,
   `newclient`): el `idOperacion` sigue en su lugar (el segundo dato) y el número de datos no cambia (`FIXED_DATA`).
   - Si trae de 8 a 64 letras, números o guiones (`/^[A-Za-z0-9-]{8,64}$/`), se usa como hoy: la misma petición
     repetida devuelve la respuesta guardada y con otros datos es `OPD`.
   - ~~Cualquier otra cosa no se toma en cuenta~~ (cambiado en la revisión, punto 2): **vacío o de menos de 8
     caracteres** (como `999`) **no se toma en cuenta**: la petición se hace sin fila de `idempotency` (ni se busca ni
     se guarda). De 8 en adelante, si no cumple la forma, `PIN` como hoy.
   - Por qué en las siete y no solo en `send` y `pay` (las dos que él conoce, de la 0.12): una sola regla para el
     mismo dato en todo el contrato. Las otras cinco no se las hemos mandado y son adelantadas.
2. **Código** (`app/server/src/text-protocol-routes.ts`): `operationOf(value)` devuelve el texto si cumple la forma y
   `undefined` si no, sin lanzar. `send` y `pay`, que hoy repiten la expresión, pasan a usarla. En cada petición,
   `scope`, la búsqueda en `state.idempotency` y el `push` se hacen solo con `idOperacion` definido. `cashChange`
   recibe `idOperacion: string | undefined`. Nada más cambia: huellas, orden de los demás errores, permisos y
   funciones de la web quedan igual.
3. **Qué pasa al repetir sin `idOperacion`** (lo que hay que contarle), mirado en el código:
   - `send`: registra otro envío. **Es el riesgo**: si no le llega la respuesta y repite, quedan dos envíos.
   - `cashadd`: entrega el efectivo dos veces a la caja.
   - `pay`: la segunda responde `ENP` (ya entregado): el dinero no sale dos veces. Pero la aplicación no recibe el
     registro con `OK`: tiene que mirarlo en Envíos Entregados o en el Listado de Recibos.
   - `cancel`: la segunda responde `ENP` (ya cancelado): no se devuelve dos veces.
   - `newclient`: la segunda responde `CYE` con el `idCliente` del que se creó.
   - `cashopen`: la segunda responde `ECI` (estado 1, abierta hoy). `cashclose`: `ECI` (estado 2, cerrada hoy).
4. **Contrato** `docs/protocolo-cyp/Protocolo CYP 0.19.txt` (renombrado desde la 0.18 con `git mv`): `(NUEVO)` en lo
   que cambia; la descripción de `idOperacion` de Registrar Envío (3.2) dice primero que es opcional y qué pasa sin él
   (antes de repetir un envío sin respuesta, mirar el Listado de Recibos), y deja las reglas a–h para quien lo use; lo
   mismo, corto, en Entregar Envío (5.2), Cancelar (3.3), Nuevo Cliente (2.4) y la caja (sección 7); la tabla de
   errores y el orden de comprobación dicen «si viene»; el punto 12 de «Por confirmar» se quita (respondido);
   «Lo nuevo de esta versión» lo cuenta. `docs/PROTOCOLO-TEXTO-PLANO.md` y `docs/API_CONTRACTS.md` al día, y en «Antes
   de producción»: sin `idOperacion` un envío repetido se registra dos veces.
5. **Pruebas** (`app/server/test/text-protocol.test.ts`): las que esperan `PIN idOperacion` (líneas 366, 367, 807,
   1301, 1362, 1415, 1612, 1810) pasan a comprobar que la petición se hace; pruebas nuevas: Registrar Envío con
   `idOperacion` vacío y con `999` registra, y repetido registra otro; Entregar sin él, la segunda `ENP`; Entrega a
   Caja sin él, dos veces; con uno válido, todo como antes.

## Lo que se descartó

- **Quitar el dato** (15 datos en Registrar Envío): su aplicación ya manda 16 con `999` en ese lugar; con 15 y
  `VersionApp` al final la central no sabría si falta el `idOperacion` o la Nota. Además rompe a quien ya lo manda.
- **Ignorarlo siempre, también el válido**: quita la protección a quien sí lo quiera usar y cambia lo que ya funciona.
- **Que la central detecte sola un envío repetido** (mismos datos en pocos minutos): cambia una regla del negocio
  (dos envíos iguales seguidos pueden ser legítimos) y no se pidió. Queda anotado para antes de producción.

## Revisión EGM y cómo se resolvió

Cuatro revisores (`egm-design`, `egm-codebase-details`, `egm-implementation-readiness`, `egm-zoom-out`) y un
escéptico por cada hallazgo mayor, que no pudo refutar ninguno. Lo que cambia del plan de arriba:

| # | Hallazgo | Resolución |
|---|---|---|
| 1 | Un valor de relleno de 8 o más (fijo o repetido) sigue siendo una clave para siempre: el envío siguiente da OK con el viejo u `OPD` | El contrato y el mensaje lo dicen claro: si no lo usa, va **vacío** (`\|\|`) o como hoy; nunca un valor fijo de 8 o más. Prueba que lo fija (`OPD` con el NumEnvio del primero) |
| 2 | Regla amplia: un id con forma casi buena (`_`, `ñ`, 65 caracteres) perdería la protección sin aviso | **Regla estrecha**: solo se ignora lo vacío o lo de **menos de 8 caracteres** (cubre el `999`). De 8 en adelante tiene que cumplir la forma; si no, `PIN` como hoy. Un salto de línea o un `\|` siguen siendo `PIN` en cualquier dato |
| 3 | `pay` y `cancel` sin clave: al repetir tras una respuesta perdida llega `ENP`, que el contrato define como «lo hizo otro, no se da el dinero»: el destinatario se quedaría sin cobrar; y el registro no dice quién entregó | Sin `idOperacion`, si **ese mismo usuario** ya entregó (`paidBy`) o canceló (`cancelledBy`) el envío y el monto coincide, la central responde **OK con el registro**, sin mover la caja: lo mismo que la repetición con clave. `ENP` queda para «lo hizo otro», y las notas 1 y 3 de 5.2 y la 3 de 3.3 siguen siendo ciertas. Se escribe que una petición nueva de ese mismo usuario sobre un envío ya entregado también recibe OK (sin clave la central no las distingue), con la Fecha_Pago de entonces |
| 4 | `cashadd` sin clave: repetida, anota el efectivo dos veces | Opcional también (una sola regla), y el contrato dice en 7.4: sin `idOperacion`, antes de repetir una Entrega a Caja sin respuesta, pida Estado de la Caja (7.1) y mire el Saldo. En «Antes de producción» |
| 5 | No se evaluó que la central dé la clave, que es lo que él dijo | Anotado en «Antes de producción» como el camino para recuperar la protección (por ejemplo, que Cotizar devuelva una clave y Registrar Envío la traiga de vuelta). No se hace ahora: él pidió que no se tome en cuenta, y eso funciona con la regla de hoy |
| 6 | La regla general de repetir (Notas Generales 4, los dos «paso a paso», `EIC`) contradice la 3.2 nueva | Se reescriben: sin `idOperacion`, Registrar Envío y Entrega a Caja no se repiten a ciegas (mirar antes el Listado de Recibos o el Estado de la Caja) |
| 7 | Las 8 líneas de prueba no se pueden cambiar en su lugar (la petición se haría y rompería lo que sigue) | Se quitan de sus tablas de errores y se escribe **una prueba aparte** para las siete peticiones sin clave, con los límites (7 y 8 caracteres, 64 y 65, `_`, `ñ`, salto de línea) |
| 8 | Repetir Abrir y Cerrar Caja sin clave da `ECI` con el estado de ahora, no siempre 1 o 2 | Se escribe así: `ECI` con el idEstadoCaja de ahora; puede querer decir que la operación sí se hizo: pida Estado de la Caja |
| 9 | Faltaban en la lista: el punto 12 de «Por confirmar», los encabezados de `text-protocol.ts` y `text-protocol-routes.ts`, comentarios que quedan falsos | El punto 12 se responde en su lugar (sin renumerar); encabezados y comentarios al día |
| 10 | La prueba en la demo podría registrar un envío si la caja de `cob` estuviera abierta | Se lee antes `/cyp_cash`; si la caja de pesos está abierta, se prueba con un TotalAPagar equivocado (`CCA`), que no registra nada |

Registrar Envío sin clave sigue sin protección (dos envíos si se repite): no se añade una regla que adivine
repeticiones por los datos, porque cambiaría el negocio (dos envíos iguales seguidos pueden ser legítimos). El contrato
le dice que, antes de repetir uno sin respuesta, mire el Listado de Recibos (4.1).

## Cómo se comprueba

Tipos, `pnpm build:public`, suite del servidor, PostgreSQL real (envío sin `idOperacion` dos veces = dos envíos;
con uno válido, uno), y en la demo con `cob`, sin registrar nada: su misma petición arreglada en importes y forma de
pago, con `999`, responde `CNA` (caja sin abrir) en vez de `PIN idOperacion`.

## Revisión del código y cómo se resolvió

Tres revisores sobre el código ya escrito (corrección, contrato frente al código, pruebas) y un escéptico por cada
hallazgo mayor; ninguno se pudo refutar.

| # | Hallazgo | Resolución |
|---|---|---|
| 1 | Sin clave, `pay` y `cancel` respondían `OK` a **cualquier** petición posterior de la misma cuenta sobre un envío que ella ya entregó o canceló, también si lo hizo en la web o días antes: el contrato manda dar el dinero con `OK`, así que se podía pagar o devolver dos veces | El `OK` sin clave solo vale si esa misma cuenta lo entregó o canceló **por el protocolo, sin clave, hace menos de 15 minutos** (`KEYLESS_REPEAT_MS`). Esas dos peticiones dejan una fila propia por envío (`cyp:usuario:sin-clave:pay:idEnvio`, `…:cancel:idEnvio`), sin datos de personas. Con clave, en la web, por otra cuenta o pasado ese tiempo: `ENP`. Pruebas: entrega con clave y entrega en la web, y luego sin clave, `ENP`; la fila envejecida 16 minutos, `ENP` |
| 2 | El contrato decía que ese `OK` era siempre «la entrega que se quedó sin respuesta», y en Cancelar no avisaba de no devolver dos veces | 5.2 y 3.3 dicen los 15 minutos, que es entonces cuando se da (o devuelve) el dinero si no se dio con un `OK` anterior, y que pasado ese tiempo llega `ENP` (mirar Envíos Entregados o Datos del Recibo). El paso a de la nota 4 de 3.3 dice qué quiere decir un `OK` |
| 3 | Las notas 7 de 5.2 y 3.3 (orden de comprobación) no tenían el paso nuevo | Añadido entre `MNC` y `ENP`, con `(NUEVO)` |
| 4 | Frases de `ENP` más estrechas que el código | Reescritas: sin clave, `ENP` es todo lo que no sea la misma petición de hace un momento |
| 5 | «Contéstenos los 13» con el 12 ya respondido | «los que siguen abiertos (todos menos el 12)» |
| 6 | `PROTOCOLO-TEXTO-PLANO.md` seguía diciendo que una repetición nunca hace nada dos veces | Esas viñetas dicen «con `idOperacion`» |
| 7 | Cinco peticiones se quedaron sin prueba de `PIN` para una clave de 8 o más mal escrita | Vuelven a sus tablas con `con espacio` (`pay`, `cashopen`, `cashclose`, `cashadd`, `cancel`) |
| 8 | En `cancel` sin clave no se comprobaba que `MNC` va antes del `OK` | Prueba añadida |
| 9 | Dos comentarios de las pruebas no decían lo que se comprobaba; faltaba un salto de línea dentro de un valor largo | Corregidos; `1234567\n8` añadido |
