# Mantener la API activa al perder una conexión libre de PostgreSQL

Plan de Codex del 16 de diciembre de 2026.

## Detailed Implementation Plan

El registro de Render de las 11:01 (hora dominicana) muestra que Node terminó
al recibir un evento `error` sin oyente en `BoundPool`. La traza viene de
`idleListener` de `pg-pool` 3.14.0. Se desconoce la causa de la desconexión.

1. **Modify** `app/server/src/store.ts`. En el constructor de `PostgresStore`, justo
   después de crear el grupo de conexiones, escuchar `error` durante toda su
   vida con `this.pool.on("error", ...)`. Emitir una vez por evento el aviso
   `console.warn("PostgreSQL: se perdió una conexión inactiva.")`. Omitir el
   error y el cliente porque pueden incluir los datos de conexión.
2. Dejar que `pg-pool` retire el cliente dañado, como hace antes de emitir
   el evento. La siguiente consulta podrá pedir otra conexión. Mantener intactos
   los errores de las consultas activas, las transacciones y el cierre del grupo.
   No repetir ninguna operación ni cambiar el esquema o la configuración.
3. **Create** `app/server/test/postgres-pool.test.ts`. Crear un almacén sin conectarlo
   y emitir dos errores sintéticos en su grupo. Comprobar que ambos se manejan,
   que el aviso solo contiene el texto previsto y que el almacén se cierra.
   Usar `node:test`, `t.mock.method(console, "warn", ...)`, el acceso de prueba
   por índice a `store["pool"]` y `finally` para `store.close()`.
4. En un clúster temporal de PostgreSQL en 127.0.0.1, obtener `pg_backend_pid()`
   desde el grupo y devolver la conexión. Preparar la captura del aviso.
   Desde una sesión de control, comprobar que ese PID está inactivo en la base
   de prueba. Provocar el cierre en la propia conexión de dos formas, con
   `SET idle_session_timeout = '650ms'` y cortando el socket local tras devolver
   el cliente al grupo. Esperar hasta cinco segundos y comprobar que la siguiente
   consulta del mismo almacén usa otro PID. Una consulta errónea debe seguir
   fallando. Cerrar las conexiones en `finally` y retirar el clúster de prueba.
5. Ejecutar pruebas del servidor, comprobación de tipos y compilación pública.
   Verificar en Render la versión y la salud de la demo sin alterar sus datos.

## Comprobaciones locales

- La prueba de regresión falló antes del cambio y pasó después.
- Con PostgreSQL 17.6 y las migraciones 001–054 en una base vacía, cada
  escenario cerró dos conexiones. Los dos cortes de socket produjeron
  `Connection terminated unexpectedly`, igual que en Render. En los cuatro
  cortes la API siguió en el mismo proceso, registró un aviso por corte y usó
  otra conexión. Las ocho comprobaciones de `/api/health` devolvieron 200 y
  ambas comprobaciones de esquema dieron positivo. Una división por cero
  siguió devolviendo el error SQL `22012` en ambos escenarios.
- Servidor, 531 pruebas aprobadas, 27 omitidas y ninguna fallida.
  Pasaron `pnpm -r typecheck` y `pnpm build:public`.
