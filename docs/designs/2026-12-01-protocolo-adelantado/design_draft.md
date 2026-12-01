# Protocolo adelantado: lo que todavía no se podía hacer desde la aplicación (0.15 a 0.18)

Plan escrito por Claude Code (Fable 5.2) el 2026-12-01, en la laptop de Rardiel, sobre `main` `bb50609` (protocolo 0.14).
Esta es la versión posterior a la revisión EGM de cuatro revisores (ver `goldfish_review_report.md`). El detalle de cada
entrega va en su propio archivo de esta carpeta; el de la primera es `entrega-1-caja.md`.

## De dónde sale

Rardiel preguntó el 2026-12-01 qué pediría después la otra parte. Claude Code le dio una lista, que es una deducción y no
algo que la otra parte haya dicho: abrir la Caja de Remesas desde la aplicación, crear un cliente nuevo, los datos del
recibo para imprimirlo, más números en vez de textos (bancos con número; identificador del envío y del usuario más
cortos) y, después, ver los envíos ya entregados y cancelar un envío. Rardiel: «Ok, hazlo todo totalmente, para estar un
paso por delante». Es el permiso expreso para las peticiones públicas nuevas de esa lista.

La otra parte tiene el documento 0.12. No consta que se le mandara la 0.14.

## Decisiones de Rardiel (2026-12-01, en el diálogo de preguntas)

1. **Cliente nuevo sin envío:** «Sí, que lo guarde antes». En la web un Cajero solo guarda un cliente junto con su envío;
   la aplicación podrá guardarlo antes. Pueden quedar clientes sin envío.
2. **Bancos con número e identificadores cortos:** «Sí, espera a que las pida». No se hacen.
3. **Fusiones:** «Sí, fusiona tú las 4 entregas». La IA fusiona los dos PR de cada entrega cuando pasen las pruebas.

## Las cuatro entregas

Cada una es un par de PR (a `main` y a la demo) y una versión del documento. A la otra parte se le manda siempre el
último documento, que marca con `(NUEVO)` lo nuevo desde la 0.12.

| Entrega | Versión | Peticiones | Por qué en ese orden |
| --- | --- | --- | --- |
| 1. Caja de Remesas | 0.15 | `cash`, `cashopen`, `cashclose`, `cashadd` | Sin la caja abierta no se registra ni se entrega: es lo primero que lo frena. |
| 2. Recibo y entregados | 0.16 | `receipt`, `paid` | Solo leen. |
| 3. Cancelar | 0.17 | `cancel` | La que más riesgo tiene: devuelve dinero. |
| 4. Cliente nuevo | 0.18 | `routes`, `newclient` | Para el uso real; las pruebas se hacen con los clientes que ya hay. |

No se hace: la lista de bancos, ni cambiar `idEnvio` e `idUsuario` (decisión 2). Tampoco retirar efectivo de la caja ni
la lista de movimientos de la caja: nadie los nombró y el Saldo ya viene en Estado de la Caja.

## Reglas comunes a todas las peticiones nuevas

- **Son adaptadores** de las funciones que ya usa la web, con sus mismos permisos. Ninguna respuesta de las peticiones
  de hoy cambia.
- **Toda petición que escribe lleva `idOperacion`** como segundo dato, igual que Registrar Envío y Entregar Envío. La
  misma petición repetida devuelve su respuesta; el mismo `idOperacion` con otros datos, `OPD`. Así, un código de «ya
  estaba hecho» quiere decir siempre que lo hizo otra operación.
- **Toda petición que escribe lleva un número fijo de datos**, y con otro número responde `PIN` con `Parametros`. La
  `VersionApp` va siempre después del último.
- **Orden dentro de una petición que escribe**, el de `send` y `pay`:
  1. formato de los datos (`PIN`), antes de la transacción;
  2. sesión, cuenta y permiso (por la ruta equivalente de la web y por su nombre);
  3. el `idOperacion` (respuesta guardada u `OPD`);
  4. las reglas del negocio, con la función de la web entre `guardCatalogChanges` y su comprobación;
  5. la traza (`recordMutationTrace`, con el nombre de la petición) y la fila de `idempotency`.
- **Códigos de error:** uno nuevo solo cuando la aplicación tiene que hacer algo distinto. Se reutilizan `MNC` (un monto
  que no coincide), `PNV`, `ENE`, `ENP`, `CNA` y `CSF`, cada uno con su mensaje propio en esa petición.
- **Banderas de permiso:** no se añade ninguna a Iniciar Sesión. Quien no puede recibe `SPE`.
- **En el documento**, las peticiones nuevas van marcadas como propuesta: las adelantamos nosotros y pueden cambiar
  hasta que la otra parte las confirme (un punto 13 en las preguntas del final).
- **Pruebas:** un `test()` por grupo de peticiones, con su propio servidor; como mucho 10 inicios de sesión por prueba.
  Los estados de días anteriores se arman en el estado antes de arrancar, con las funciones que aceptan la fecha.

## Lo resuelto de las entregas 2 a 4

Se detalla y se revisa cada una antes de programarla. Lo que ya quedó decidido en la revisión:

- **Datos del Recibo (`receipt`):** `idSesion|NumEnvio`. Responde `Envio|Empresa|Detalle`.
  - `Empresa`: `Nombre;Eslogan;Direccion;Telefono;RNC;NotaPie`. Son los datos guardados en el envío; si están sin
    configurar (nombre genérico y sin eslogan, dirección, teléfono ni RNC), los de hoy. El logo y el correo no vienen.
  - `Detalle`: `CodigoRemitente;DireccionDestinatario;CargoEntrega;idTipoTarjeta;RegistradoPor;Fecha_Cancelacion;MotivoCancelacion;ReferenciaDevolucion`.
  - Lo pide quien ve el envío por `canSeeOutgoing` o `canSeeReceipt`. Tiene su propia comprobación de dos permisos,
    como Listado de Monedas.
  - El documento lleva los textos fijos de los dos recibos y dice que `clean()` cambia `| ! ; @` por espacios.
- **Envíos Entregados (`paid`):** `idSesion[|FechaInicial[|FechaFinal[|Pagina]]]`, con las reglas de fechas de `recs`,
  por el día de `paidAt` y los más recientes primero.
- **Cancelar (`cancel`):** `idSesion|idOperacion|NumEnvio|TotalAPagar|Motivo|ReferenciaDevolucion|DevolucionVerificada`,
  siempre 7 datos.
  - Orden: `ENE`, `MNC`, `ENP`, envío de otro (código propio, no `SPE`), los datos de la devolución, `CNA`, `CSF`.
  - Sin referencia con un pago que no fue en efectivo, `PIN`; sin verificar, `PNV` con su mensaje.
- **Cliente nuevo (`newclient`):** `idSesion|idOperacion|Nombre|Identificacion|Telefono|Direccion|idRuta|idMoneda`,
  siempre 8 datos; sin `Lado`. Con una identificación que ya existe, `CYE` con el `idCliente`, y el documento pide que
  el usuario confirme que es esa persona. Va a «Antes de producción» que pueden quedar clientes sin envío.

## Lo que cuesta

- **Son peticiones que nadie ha pedido todavía.** Si la otra parte las quiere de otra forma, habrá que cambiarlas; por
  eso van marcadas como propuesta.
- **Cuatro versiones del documento seguidas.** A la otra parte solo le llega la última.
- Lo propio de cada entrega está en su archivo.
