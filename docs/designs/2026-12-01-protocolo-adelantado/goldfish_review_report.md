# Revisión EGM del plan: protocolo adelantado (0.15 a 0.18)

Una etapa completa con cuatro revisores nuevos sobre el primer borrador de `design_draft.md` (2026-12-01), que traía
nueve peticiones en una sola entrega: `egm-codebase-details` (el plan contra el código), `egm-zoom-out` (alcance),
`egm-design` (el diseño del protocolo) y `egm-implementation-readiness` (si se puede programar sin adivinar). Los
hallazgos los resolvió Claude Code (Fable 5.2). Tres decisiones se le preguntaron a Rardiel y están en el plan.

Ninguno encontró una afirmación falsa sobre el código. Los cuatro dijeron que el borrador no estaba listo.

## Bloqueantes

- **Cerrar Caja podía cerrar otra caja** (codebase-details y design). La petición nombraba solo la moneda, y la función
  no mira la fecha. Con la respuesta perdida, una repetición al día siguiente cerraba la caja de ese día.
  **Resuelto:** la petición lleva la `Fecha` de la caja y un `idOperacion`.
- **Abrir Caja y Cliente Nuevo sin `idOperacion`** (design). Un código de «ya estaba» no decía si lo hizo esta petición
  u otra, y añadir el `idOperacion` después movería todos los datos. **Resuelto:** toda petición que escribe lo lleva
  como segundo dato.
- **El registro de la caja cargaba dos sentidos en un mismo dato** y le faltaba el descargo (design). **Resuelto:** diez
  datos, cada uno con un solo sentido.
- **Cerrar una caja de un día anterior no deja la moneda «cerrada hoy»** (codebase-details). **Resuelto:** las que
  escriben responden el registro de esa moneda como queda después.
- **Guardar un cliente sin envío** no lo deja la web, y «hazlo todo» no lo decide (zoom-out). **Resuelto:** se le
  preguntó a Rardiel: «Sí, que lo guarde antes».
- **Los números de los bancos** salían del lugar en una lista de la interfaz (zoom-out y design). **Resuelto:** no se
  hace; Rardiel: «Sí, espera a que las pida».
- **Nueve peticiones sin pedir en un solo par de PR** (zoom-out). **Resuelto:** cuatro entregas; Rardiel autorizó que
  la IA fusione cada una.
- **Faltaba el detalle para programar** (implementation-readiness): la tabla de errores de cada función y su Dato, los
  formatos y límites, el orden de las comprobaciones, lo que hay que añadir a cada tabla del protocolo y las líneas del
  documento que cambian. **Resuelto:** el detalle de cada entrega va en su archivo, empezando por `entrega-1-caja.md`.

## Menores, resueltos

- **Códigos de error:** de siete nuevos a uno por entrega como mucho. En la caja, `ECI` con el estado en el Dato; los
  montos que no coinciden reutilizan `MNC` con su mensaje (zoom-out).
- **Un dato omitido y la `VersionApp`:** una versión como `3.10` se podía leer como un monto (codebase-details).
  **Resuelto:** número fijo de datos, y ninguna petición que escribe termina en un monto.
- **El monto de apertura fijo** también aplica con un cierre en cero si el usuario no tiene el permiso de editarlo; un
  Cajero no lo tiene (codebase-details e implementation-readiness). Corregido en el registro.
- **Faltaba meter dinero en una caja abierta** (zoom-out): con la apertura fija, es la única forma de darle fondos.
  **Añadida** a la primera entrega (`cashadd`).
- **Nombres:** `cashopen` y `cashclose` en vez de `open` y `close`; `idEstadoCaja`; `YYYYMMDD` (design).
- **Reglas duplicadas** de la interfaz (los cuatro estados y los datos de la empresa), que el servidor no puede
  importar (zoom-out y codebase-details). **Resuelto:** una función exportada en el servidor, atada por pruebas a lo
  que hace la función que abre la caja.
- **Las peticiones nuevas no quedan firmes:** el documento las marca como propuesta (zoom-out y design).
- **Sin banderas nuevas en Iniciar Sesión**; el registro de la caja trae `PuedeAbrir` y `PuedeCerrar` (design).
- **Cancelar** (para la entrega 3): siempre 7 datos; código propio para «envío de otro»; referencia que falta, `PIN`;
  la caja es la de quien registró el envío, también con un pago que no fue en efectivo (design y codebase-details).
- **Cliente nuevo** (para la entrega 4): sin `Lado`; número fijo de datos; con `CYE`, la aplicación muestra el cliente y
  el usuario confirma (design).
- **Recibo** (para la entrega 2): `NotaPie`; los textos fijos de los recibos van en el documento; lo que `clean()`
  cambia se dice (design).
- **Pruebas:** límite de 10 inicios de sesión por prueba; los estados de otros días se arman antes de arrancar
  (implementation-readiness).

## No aceptado

- **Códigos distintos para cada estado de la caja** (design proponía mantenerlos, con su Dato). Se prefirió un solo
  código con el estado en el Dato, como `ENP`: la aplicación hace lo mismo en todos los casos, que es volver a pedir
  Estado de la Caja.
- **Quitar Cerrar Caja** no lo pidió nadie; el de alcance dijo que se quede, con sus avisos en el documento.

## Sin objeción

- Los permisos de cada petición frente a la web.
- Reutilizar las funciones de la web sin tocarlas.
- No cambiar `idEnvio` ni `idUsuario`.
- El `TotalAPagar` como seguro al cancelar, y los datos del recibo elegidos.
