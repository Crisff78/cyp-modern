import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildApp } from "../src/app.js";
import { seed } from "../src/seed.js";
import { MemoryStore } from "../src/store.js";
import { businessDate, hashPassword, type State, type User } from "../src/domain.js";
import { DEMO_PASSWORD } from "../src/demo-credentials.js";
import { DEMO_CASHIER_EMAIL, enrichCashierDemo } from "../src/demo-cashier-scenarios.js";
import { cashBalance, closeRemittanceCash, openRemittanceCash, remittanceReceiptIssuer, remittanceSnapshot, setCommissionPolicy, setDailyRate, withdrawRemittanceCash } from "../src/remittances.js";
import { cleanReceiptFooterNote, remittanceReceipt } from "../../shared/remittances/receipt.js";
import { MAX_ADDRESS_LENGTH, protocolStamp } from "../src/text-protocol.js";
import type { CardVault } from "../src/card-vault.js";

// Synthetic data only. The figures are those of the example of the document: 5 % of commission, 2 % of delivery
// charge and the dollar bought at 59.25.
const admin: User = { id: "demo-admin", name: "Administración", role: "admin" };
const operators: User[] = [admin, { id: "demo-collector", name: "Cobrador", role: "collector", collectorId: "col-1" }];
const secret = "synthetic-text-protocol-secret-for-isolated-tests";
const account = (id: string, email: string, role: User["role"], password = DEMO_PASSWORD) => {
  const at = new Date().toISOString();
  return { id, name: `Cuenta ${id}`, email, role, ...hashPassword(password), credentialVersion: 1, status: "active" as const, createdAt: at, updatedAt: at };
};
// A password with what an address cannot carry as it is: by GET it travels encoded with %.
const SIGNS = "50%+1 #clave&más?";
// A password whose end reads as the version an application may add: it must come in with and without one after it.
const PIPE_AND_NUMBER = "Clave-ficticia|2.5";
function fixture() {
  const state = seed(), now = new Date(), date = businessDate(now);
  enrichCashierDemo(state, now);
  state.accounts.push(account("sup-1", "supervisora@cyp.local", "supervisor"), account("cli-user", "cliente@cyp.local", "client"),
    account("pipes", "pipes@cyp.local", "cashier", "Clave|con!pipes;y@signos 2026"), account("signos", "signos@cyp.local", "cashier", SIGNS),
    account("version", "version@cyp.local", "cashier", PIPE_AND_NUMBER));
  setCommissionPolicy(state, admin, { transactionCommissionBps: 500, managerCommissionBps: 0, deliveryCommissionBps: 200 }, now);
  setDailyRate(state, admin, { currency: "USD", rate: "59.25", purchaseRate: "59.25", saleRate: "60.00", date }, now);
  for (const operatorId of ["demo-admin", "demo-collector", "demo-cashier"])
    openRemittanceCash(state, admin, { operatorId, currency: "USD", openingAmount: 0 }, operators, now);
  Object.assign(state.clients.find((row) => row.id === "cli-2")!, { identification: "001-1234567-8", cellular: "8295550111", address: "Calle 5 #12, Santiago" });
  return state;
}
async function open(state = fixture(), publicWeb = false, demo = true, cardVault = false) {
  const store = new MemoryStore(state);
  const app = await buildApp({ store, secret, origins: [], collectorUrl: "http://127.0.0.1:5174", ...(publicWeb ? { publicWeb: true, publicOrigin: "https://demo.example.test" } : {}),
    ...(demo ? { demo: true } : { demo: false, adminEmail: "principal@example.invalid", adminPassword: "Principal-ficticia-2026!" }),
    // Only whether the central keeps cards encrypted is looked at by the protocol: no card is archived here.
    ...(cardVault ? { cardVault: {} as unknown as CardVault } : {}) });
  type Reply = { statusCode: number; headers: Record<string, unknown>; body: string };
  const check = (reply: Reply) => {
    assert.equal(reply.statusCode, 200, reply.body);
    assert.equal(reply.headers["content-type"], "text/plain; charset=utf-8");
    assert.equal(reply.headers["cache-control"], "no-store");
    assert.ok(!/[\r\n]/.test(reply.body), "one line, no line break at the end");
    assert.match(reply.body, /^(OK|ER)\|\d{14}(\||$)/);
    return reply.body.split("|");
  };
  const post = async (command: string, body: string, headers: Record<string, string> = {}) =>
    check(await app.inject({ method: "POST", url: `/cyp_${command}`, payload: body, headers: { "content-type": "text/plain; charset=utf-8", ...headers } }));
  const get = async (command: string, parameters = "", headers: Record<string, string> = {}) =>
    check(await app.inject({ method: "GET", url: `/cyp_${command}${parameters ? `?${parameters}` : ""}`, headers }));
  const login = async (user: string, password = DEMO_PASSWORD) => {
    const parts = await post("login", `${user}|${password}`);
    assert.equal(parts[0], "OK", parts.join("|"));
    return parts[2];
  };
  return { app, store, post, get, login };
}
/** ER with its five parts, the code and the Dato. */
const er = (parts: string[], code: string, dato = "") => {
  assert.equal(parts.length, 5, parts.join("|")); assert.equal(parts[0], "ER"); assert.equal(parts[2], code, parts.join("|"));
  assert.ok(parts[3].length > 0, "a message to show"); assert.equal(parts[4], dato);
};
const fields = (group: string) => group.split(";");
type Send = { idOperacion: string; idRemitente: string; idDestinatario: string; idMonedaOrigen: string; idMonedaDestino: string; Monto: string; Modo: string;
  TotalAPagar: string; MontoARecibir: string; idForma_Pago: string; Recibido: string; Referencia: string; Banco: string; Verificado: string; Nota: string };
const sendBody = (token: string, change: Partial<Send> = {}) => {
  const v: Send = { idOperacion: randomUUID(), idRemitente: "cli-1", idDestinatario: "cli-5", idMonedaOrigen: "USD", idMonedaDestino: "DOP", Monto: "100.00", Modo: "0",
    TotalAPagar: "105.00", MontoARecibir: "5806.50", idForma_Pago: "1", Recibido: "120.00", Referencia: "", Banco: "", Verificado: "", Nota: "", ...change };
  return [token, v.idOperacion, v.idRemitente, v.idDestinatario, v.idMonedaOrigen, v.idMonedaDestino, v.Monto, v.Modo, v.TotalAPagar, v.MontoARecibir,
    v.idForma_Pago, v.Recibido, v.Referencia, v.Banco, v.Verificado, v.Nota].join("|");
};

test("login: the password keeps its separators, each role gets its two permissions, and Vence is the end of the session", async () => {
  const { app, store, post } = await open();
  try {
    const ok = await post("login", `admin@cyp.local|${DEMO_PASSWORD}`);
    assert.equal(ok.length, 6); assert.equal(ok[0], "OK");
    // Porcentajes at the end (0.14): those of the example, with no surcharge for a credit card.
    assert.equal(ok[5], "5.00;2.00;0.00");
    assert.match(ok[2], /^[0-9A-F]{32}$/, "idSesion: 32 hexadecimal characters in uppercase");
    assert.deepEqual(fields(ok[3]), ["demo-admin", "Administración", "admin", "1", "1", "1"]);
    // Vence: the end of the record of the session, eight hours after it started.
    const saved = (await store.read()).adminTools!.sessions.at(-1)!;
    const ends = Date.parse(saved.expiresAt);
    assert.equal(ok[4], protocolStamp(new Date(ends)));
    assert.match(ok[4], /^\d{14}$/); assert.ok(ok[4] > ok[1], "after the FechayHora of the answer");
    const hours = (ends - Date.parse(saved.startedAt)) / 3_600_000;
    assert.equal(hours, 8);
    assert.deepEqual(fields((await post("login", `  ${DEMO_CASHIER_EMAIL.toUpperCase()} |${DEMO_PASSWORD}`))[3]), ["demo-cashier", "Cajero de práctica", "cashier", "1", "1", "1"]);
    assert.deepEqual(fields((await post("login", `supervisora@cyp.local|${DEMO_PASSWORD}`))[3]), ["sup-1", "Cuenta sup-1", "supervisor", "0", "1", "0"]);
    assert.deepEqual(fields((await post("login", `cliente@cyp.local|${DEMO_PASSWORD}`))[3]), ["cli-user", "Cuenta cli-user", "client", "0", "0", "0"]);
    assert.equal((await post("login", "pipes@cyp.local|Clave|con!pipes;y@signos 2026"))[0], "OK");
    assert.equal((await post("login", `signos@cyp.local|${SIGNS}`))[0], "OK");
  } finally { await app.close(); }
});

test("login by GET: the same petition after the ?, with the password encoded as any other datum", async () => {
  const { app, get } = await open();
  try {
    const ok = await get("login", encodeURIComponent(`admin@cyp.local|${DEMO_PASSWORD}`));
    assert.equal(ok.length, 6); assert.equal(ok[0], "OK");
    assert.deepEqual(fields(ok[3]), ["demo-admin", "Administración", "admin", "1", "1", "1"]);
    assert.match(ok[4], /^\d{14}$/);
    assert.equal((await get("quote", `${ok[2]}|USD|DOP|100.00`))[0], "OK", "the session of a GET is a session");
    assert.equal((await get("login", encodeURIComponent("pipes@cyp.local|Clave|con!pipes;y@signos 2026")))[0], "OK");
    assert.equal((await get("login", `signos@cyp.local|${encodeURIComponent(SIGNS)}`))[0], "OK");
    // A space written as + is a plus sign, not a space: that is another password.
    er(await get("login", `signos@cyp.local|${encodeURIComponent(SIGNS).replaceAll("%20", "+")}`), "UCI");
    er(await get("login"), "PIN", "Usuario");
    er(await get("login", encodeURIComponent("admin@cyp.local")), "PIN", "Clave");
    er(await get("login", "admin@cyp.local|%E0%A4%A"), "PIN", "Parametros");
  } finally { await app.close(); }
});

test("outside demo mode the sign-in is still POST only (a password does not travel in an address); the rest comes by GET", async () => {
  const { app, post, get } = await open(fixture(), false, false);
  try {
    const refused = await get("login", encodeURIComponent(`supervisora@cyp.local|${DEMO_PASSWORD}`));
    er(refused, "PIN", "Parametros"); assert.match(refused[3], /POST/);
    const ok = await post("login", `supervisora@cyp.local|${DEMO_PASSWORD}`);
    assert.equal(ok.length, 6); assert.equal(ok[0], "OK"); assert.equal(ok[5], ";;", "a supervisor does not quote");
    assert.equal((await get("recs", ok[2]))[2], "RNE", "the other petitions are taken by GET everywhere");
    assert.equal((await get("logout", ok[2]))[0], "OK");
  } finally { await app.close(); }
});

test("login: wrong or missing data", async () => {
  const { app, post } = await open();
  try {
    er(await post("login", "admin@cyp.local|otra clave"), "UCI");
    er(await post("login", "nadie@cyp.local|x"), "UCI");
    er(await post("login", "admin@cyp.local|"), "PIN", "Clave");
    er(await post("login", "admin@cyp.local"), "PIN", "Clave");
    er(await post("login", `|${DEMO_PASSWORD}`), "PIN", "Usuario");
    er(await post("login", ""), "PIN", "Usuario");
    er(await post("login", `admin@cyp.local|${DEMO_PASSWORD}\n`), "PIN", "Clave");
    er(await post("login", `${"a".repeat(201)}|x`), "PIN", "Usuario");
  } finally { await app.close(); }
});

test("login: ten a minute from one address, then DML, still with HTTP 200", async () => {
  const { app, post, get } = await open();
  try {
    // One count for the petition, by GET or by POST.
    for (let attempt = 0; attempt < 5; attempt++) er(await post("login", "admin@cyp.local|mala"), "UCI");
    for (let attempt = 0; attempt < 5; attempt++) er(await get("login", encodeURIComponent("admin@cyp.local|mala")), "UCI");
    er(await get("login", encodeURIComponent(`admin@cyp.local|${DEMO_PASSWORD}`)), "DML");
    er(await post("login", `admin@cyp.local|${DEMO_PASSWORD}`), "DML");
  } finally { await app.close(); }
});

test("the general limit answers DML in the format of the protocol", async () => {
  const { app, get } = await open();
  try {
    for (let request = 0; request < 120; request++) er(await get("noexiste"), "PNE");
    er(await get("noexiste"), "DML");
  } finally { await app.close(); }
});

test("session: missing, broken, expired and closed sessions; an unknown command", async () => {
  const { app, post, get, login } = await open();
  try {
    er(await get("clients"), "PIN", "idSesion");
    er(await post("clients", ""), "PIN", "idSesion");
    er(await post("clients", "una-sesion\n"), "PIN", "idSesion");
    er(await post("recs", "una-sesion|20260101\r\n"), "PIN", "FechaInicial");
    er(await get("clients", "esto-no-es-una-sesion"), "SNE");
    er(await get("clients", "a.b.c|perez"), "SNE");
    const expired = app.jwt.sign({ id: "demo-admin", name: "Administración", role: "admin", exp: Math.floor(Date.now() / 1000) - 60 });
    er(await get("clients", expired), "SNA");
    er(await get("cuadre", "x"), "PNE");
    er(await post("LOGIN", `admin@cyp.local|${DEMO_PASSWORD}`), "PNE");
    const token = await login("admin@cyp.local");
    assert.equal((await get("clients", token))[0], "OK");
    er(await get("logout", `${token}|sobra`), "PIN", "Parametros");
    assert.deepEqual((await get("logout", token)).length, 2, "OK|FechayHora");
    er(await get("clients", token), "SNA");
    er(await post("logout", token), "SNA");
  } finally { await app.close(); }
});

test("clients: what is searched, by pages of 100, in order, and the side of the send for a collector", async () => {
  const state = fixture();
  const first = state.clients[0];
  for (let index = 0; index < 150; index++)
    state.clients.push({ ...first, id: `pag-${String(index).padStart(3, "0")}`, code: `PAG-${String(index).padStart(3, "0")}`, name: `Paginado ${String(149 - index).padStart(3, "0")}`, routeId: "route-2" });
  state.clients.push({ ...first, id: "sep", code: "SEP;1", name: "Ana | Pérez; hija @ casa", routeId: "route-1" }, { ...first, id: "inactivo", code: "INA-1", name: "Paginado inactivo", active: false });
  const { app, post, get, login } = await open(state);
  try {
    const token = await login("admin@cyp.local");
    const one = await get("clients", `${token}|paginado`);
    assert.equal(one[2], "1"); assert.equal(one[3].split("!").length, 100);
    assert.deepEqual(fields(one[3].split("!")[0]), ["pag-149", "PAG-149", "Paginado 000", "", "8095550100", "Calle El Conde 24"], "by name, not by code or id");
    const two = await get("clients", `${token}|paginado|2`);
    assert.equal(two[2], "0"); assert.equal(two[3].split("!").length, 50);
    assert.deepEqual(fields(two[3].split("!").at(-1)!), ["pag-000", "PAG-000", "Paginado 149", "", "8095550100", "Calle El Conde 24"]);
    er(await get("clients", `${token}|paginado|3`), "CNE");
    er(await get("clients", `${token}|nadie se llama así`), "CNE");
    const all = await get("clients", token);
    assert.equal(all[2], "1"); assert.equal(all[3].split("!").length, 100);
    assert.equal((await get("clients", `${token}||2`))[3].split("!").length, 59, "8 of the seed, 150 and one with separators, less the first 100");
    // A separator inside a name never moves the fields of the answer.
    const separators = await get("clients", `${token}|hija`);
    assert.equal(separators.length, 4); assert.deepEqual(fields(separators[3]), ["sep", "SEP 1", "Ana   Pérez  hija   casa", "", "8095550100", "Calle El Conde 24"]);
    // Accents and capitals do not matter; the identification is found with or without hyphens; a phone, only with digits.
    for (const text of ["MARIA rodriguez", "001-1234567-8", "00112345678", "8295550111", "CL-0002"])
      assert.deepEqual(fields((await get("clients", `${token}|${encodeURIComponent(text)}`))[3]).slice(0, 2), ["cli-2", "CL-0002"], text);
    // GET: the pipe may come encoded, and a plus sign is a plus sign.
    assert.deepEqual(fields((await get("clients", `${token}%7CMar%C3%ADa%20Rodr%C3%ADguez%7C1%7C1`))[3])[0], "cli-2");
    er(await get("clients", `${token}|Maria+Rodriguez`), "CNE");
    assert.deepEqual(fields((await post("clients", `${token}|María Rodríguez`))[3])[0], "cli-2", "POST: the body as it comes");
    er(await get("clients", `${token}|x|0`), "PIN", "Pagina");
    er(await get("clients", `${token}|x|1|2`), "PIN", "Lado");
    er(await get("clients", `${token}|x|1|0|`), "PIN", "Parametros");
    er(await get("clients", `${token}|${"x".repeat(161)}`), "PIN", "Texto");
    er(await get("clients", `${token}|%0Aperez`), "PIN", "Texto");
    er(await get("clients", `${token}|%E0%A4%A`), "PIN", "Parametros");
    // A collector chooses the sender among the clients of his route and the recipient among all.
    const collector = await login("collector@cyp.local");
    const own = (await get("clients", `${collector}|cl-000`))[3].split("!").map((row) => fields(row)[0]);
    assert.deepEqual(own, ["cli-1", "cli-4", "cli-2", "cli-3"]);
    assert.equal((await get("clients", `${collector}|cl-000|1|1`))[3].split("!").length, 8);
    er(await get("clients", await login("supervisora@cyp.local")), "SPE");
    er(await get("clients", await login("cliente@cyp.local")), "SPE");
  } finally { await app.close(); }
});

test("client: the eight fields, and CNE, CIN and CFR with the idCliente", async () => {
  const state = fixture();
  state.clients.push({ ...state.clients[0], id: "inactivo", code: "INA-1", name: "Inactivo", active: false }, { ...state.clients[5], id: "euros", code: "EUR-1", name: "Con moneda", preferredCurrency: "EUR" });
  const { app, get, login } = await open(state);
  try {
    const token = await login("admin@cyp.local");
    const ok = await get("client", `${token}|cli-2`);
    assert.equal(ok.length, 3);
    assert.deepEqual(fields(ok[2]), ["cli-2", "CL-0002", "María Rodríguez", "001-1234567-8", "8095550100", "8295550111", "Calle 5 #12, Santiago", "1"]);
    assert.equal(fields((await get("client", `${token}|euros|1`))[2])[7], "3");
    assert.equal(fields((await get("client", `${token}|cli-1`))[2]).length, 8, "empty fields keep their place");
    er(await get("client", `${token}|no-existe`), "CNE", "no-existe");
    er(await get("client", `${token}|inactivo`), "CIN", "inactivo");
    er(await get("client", token), "PIN", "idCliente");
    er(await get("client", `${token}|cli-2|3`), "PIN", "Lado");
    er(await get("client", `${token}|${"x".repeat(81)}`), "PIN", "idCliente");
    const collector = await login("collector@cyp.local");
    er(await get("client", `${collector}|cli-5`), "CFR", "cli-5");
    er(await get("client", `${collector}|cli-5|0`), "CFR", "cli-5");
    assert.equal((await get("client", `${collector}|cli-5|1`))[0], "OK");
  } finally { await app.close(); }
});

test("quote: the example of the document, asked in its three ways", async () => {
  const { app, post, get, login } = await open();
  try {
    const token = await login(DEMO_CASHIER_EMAIL);
    // Since 0.13 three data more at the end: the percentage, the surcharge and the total of a credit card (0 % here).
    const example = "100.00;5.00;105.00;5806.50;5.00;118.50;59.250000;1.000000;0.00;0.00;105.00";
    const ok = await get("quote", `${token}|USD|DOP|100.00`);
    assert.equal(ok.length, 3); assert.equal(ok[2], example);
    assert.equal((await get("quote", `${token}|USD|DOP|100.00|0`))[2], example);
    assert.equal((await get("quote", `${token}|USD|DOP|105.00|1`))[2], example);
    assert.equal((await get("quote", `${token}|USD|DOP|5806.50|2`))[2], example);
    assert.equal((await post("quote", `${token}|USD|DOP|100.00`))[2], example);
    // Dollars to dollars: bought at 59.25 and sold at 60.00.
    assert.deepEqual(fields((await get("quote", `${token}|USD|USD|100.00`))[2]).slice(6, 8), ["59.250000", "60.000000"]);
    assert.deepEqual(fields((await get("quote", `${token}|DOP|DOP|1000.00`))[2]), ["1000.00", "50.00", "1050.00", "980.00", "5.00", "20.00", "1.000000", "1.000000", "0.00", "0.00", "1050.00"]);
    er(await get("quote", `${token}|EUR|DOP|100.00`), "TNE");
    er(await get("quote", `${token}|USD|DOP|0.00`), "MIN");
    er(await get("quote", `${token}|DOP|USD|0.10`), "MIN");
    for (const amount of ["100", "100.5", "100,00", "-100.00", "1e2"]) er(await get("quote", `${token}|USD|DOP|${amount}`), "PIN", "Monto");
    er(await get("quote", `${token}|USD|DOP`), "PIN", "Monto");
    er(await get("quote", `${token}|usd|DOP|100.00`), "PIN", "idMonedaOrigen");
    er(await get("quote", `${token}|USD|4|100.00`), "PIN", "idMonedaDestino");
    er(await get("quote", `${token}|USD|DOP|100.00|3`), "PIN", "Modo");
    er(await get("quote", await login("supervisora@cyp.local") + "|USD|DOP|100.00"), "SPE");
  } finally { await app.close(); }
});

test("send: cash with change, a transfer, and the same idOperacion never registers twice", async () => {
  const { app, store, post, login } = await open();
  try {
    const token = await login(DEMO_CASHIER_EMAIL);
    const body = sendBody(token, { Nota: "Envío de prueba" });
    const ok = await post("send", body);
    assert.equal(ok.length, 3);
    const envio = fields(ok[2]);
    assert.equal(envio.length, 10);
    assert.match(envio[0], /^[0-9a-f-]{36}$/); assert.equal(envio[1], "ENV00000001"); assert.equal(envio[2], "REC00000001");
    assert.match(envio[3], /^[0-9A-F]{16}$/); assert.match(envio[4], /^\d{14}$/);
    assert.deepEqual(envio.slice(5), ["100.00", "5.00", "105.00", "5806.50", "15.00"]);
    const saved = (await store.read()).remittances.transfers;
    assert.equal(saved.length, 1); assert.equal(saved[0].sendingUserId, "demo-cashier"); assert.equal(saved[0].note, "Envío de prueba");
    assert.equal(saved[0].payment?.method, "cash"); assert.equal(saved[0].payment?.tenderedAmount, 12000); assert.equal(saved[0].payment?.changeAmount, 1500);

    // The same petition again, also with another session of the same user: the same send, and still only one.
    assert.equal((await post("send", body))[2], ok[2]);
    const again = await login(DEMO_CASHIER_EMAIL);
    assert.equal((await post("send", [again, ...body.split("|").slice(1)].join("|")))[2], ok[2]);
    assert.equal((await store.read()).remittances.transfers.length, 1);
    // The same idOperacion with other data: the send was already registered, and the Dato says which one.
    const idOperacion = body.split("|")[1];
    er(await post("send", sendBody(token, { idOperacion, Nota: "otra nota" })), "OPD", "ENV00000001");
    er(await post("send", sendBody(token, { idOperacion, Monto: "200.00", TotalAPagar: "210.00", MontoARecibir: "11613.00" })), "OPD", "ENV00000001");
    // Another user may use the same idOperacion: it is his own.
    const other = await login("admin@cyp.local");
    assert.equal(fields((await post("send", sendBody(other, { idOperacion })))[2])[1], "ENV00000002");

    const transfer = fields((await post("send", sendBody(token, { idForma_Pago: "3", Recibido: "", Referencia: "TRF99812", Banco: "Banco Popular", Verificado: "1" })))[2]);
    assert.deepEqual(transfer.slice(1, 3), ["ENV00000003", "REC00000003"]); assert.equal(transfer[9], "0.00");
    const deposit = fields((await post("send", sendBody(token, { idForma_Pago: "4", Recibido: "", Referencia: "DEP-1", Verificado: "1", Modo: "2", Monto: "5806.50" })))[2]);
    assert.deepEqual(deposit.slice(5), ["100.00", "5.00", "105.00", "5806.50", "0.00"]);
    const exact = fields((await post("send", sendBody(token, { Recibido: "", Modo: "1", Monto: "105.00" })))[2]);
    assert.deepEqual(exact.slice(5), ["100.00", "5.00", "105.00", "5806.50", "0.00"]);
    const stored = (await store.read()).remittances.transfers;
    assert.deepEqual(stored.map((row) => row.payment?.method), ["cash", "cash", "transfer", "deposit", "cash"]);
    assert.equal(stored[2].payment?.reference, "TRF99812"); assert.equal(stored[2].payment?.bank, "Banco Popular");
  } finally { await app.close(); }
});

test("send by GET: the same sixteen data after the ?, one send, and by POST it is the same petition", async () => {
  const { app, store, post, get, login } = await open();
  const sends = async () => (await store.read()).remittances.transfers;
  try {
    const token = await login(DEMO_CASHIER_EMAIL);
    const petition = sendBody(token, { Nota: "Envío por GET, con ñ y espacios" });
    const ok = await get("send", encodeURIComponent(petition));
    assert.equal(ok.length, 3); assert.equal(ok[0], "OK"); assert.equal(fields(ok[2])[1], "ENV00000001");
    assert.equal((await sends())[0].note, "Envío por GET, con ñ y espacios");
    // The same address opened again, and the same data by POST: the send that was registered, never another one.
    assert.equal((await get("send", encodeURIComponent(petition)))[2], ok[2]);
    assert.equal((await post("send", petition))[2], ok[2]);
    assert.equal((await sends()).length, 1);
    er(await get("send", encodeURIComponent(sendBody(token, { idOperacion: petition.split("|")[1], Nota: "otra nota" }))), "OPD", "ENV00000001");
    // A HEAD is not a petition: it registers no send and opens no session.
    const sessions = (await store.read()).adminTools!.sessions.length;
    assert.notEqual((await app.inject({ method: "HEAD", url: `/cyp_send?${encodeURIComponent(sendBody(token))}` })).statusCode, 200);
    assert.notEqual((await app.inject({ method: "HEAD", url: `/cyp_login?${encodeURIComponent(`admin@cyp.local|${DEMO_PASSWORD}`)}` })).statusCode, 200);
    assert.equal((await sends()).length, 1); assert.equal((await store.read()).adminTools!.sessions.length, sessions);
    // An address longer than the servers on the way take is refused whole, and says how to send it: by POST.
    const long = sendBody(token, { Nota: "ñ".repeat(2000) });
    assert.ok(encodeURIComponent(long).length > MAX_ADDRESS_LENGTH);
    const refused = await get("send", encodeURIComponent(long));
    er(refused, "PIN", "Parametros"); assert.match(refused[3], /POST/);
    assert.equal((await sends()).length, 1);
    assert.equal(fields((await post("send", long))[2])[1], "ENV00000002");
  } finally { await app.close(); }
});

test("send: each error of the document, and a failed attempt leaves the idOperacion free", async () => {
  const state = fixture();
  state.clients.push({ ...state.clients[0], id: "inactivo", code: "INA-1", name: "Inactivo", active: false });
  const { app, store, post, login } = await open(state);
  try {
    const token = await login(DEMO_CASHIER_EMAIL);
    const send = (change: Partial<Send> = {}, session = token) => post("send", sendBody(session, change));
    er(await post("send", sendBody(token).split("|").slice(0, 15).join("|")), "PIN", "Parametros");
    er(await post("send", `${sendBody(token)}|`), "PIN", "Parametros");
    er(await send({ idOperacion: "con espacios y más" }), "PIN", "idOperacion");
    er(await send({ idRemitente: "" }), "PIN", "idRemitente");
    er(await send({ idMonedaDestino: "PESO" }), "PIN", "idMonedaDestino");
    er(await send({ Monto: "100" }), "PIN", "Monto");
    er(await send({ Modo: "" }), "PIN", "Modo");
    er(await send({ TotalAPagar: "" }), "PIN", "TotalAPagar");
    er(await send({ MontoARecibir: "5806.5" }), "PIN", "MontoARecibir");
    er(await send({ idForma_Pago: "5" }), "PIN", "idForma_Pago");
    er(await send({ idForma_Pago: "" }), "PIN", "idForma_Pago");
    er(await send({ Recibido: "120" }), "PIN", "Recibido");
    er(await send({ Referencia: "no va con efectivo" }), "PIN", "Referencia");
    er(await send({ Verificado: "1" }), "PIN", "Verificado");
    er(await send({ idForma_Pago: "3", Referencia: "TRF-1", Verificado: "1" }), "PIN", "Recibido");
    er(await send({ idForma_Pago: "3", Recibido: "", Verificado: "1" }), "PIN", "Referencia");
    er(await send({ idForma_Pago: "4", Recibido: "", Referencia: "DEP-1", Verificado: "sí" }), "PIN", "Verificado");
    er(await send({ idForma_Pago: "4", Recibido: "", Referencia: "DEP-1", Banco: "x".repeat(161), Verificado: "1" }), "PIN", "Banco");
    er(await send({ Nota: "x".repeat(2001) }), "PIN", "Nota");
    er(await post("send", `${sendBody(token)}\n`), "PIN", "Nota");

    er(await send({ idDestinatario: "cli-1" }), "MCL");
    er(await send({ idRemitente: "no-existe" }), "CNE", "no-existe");
    er(await send({ idDestinatario: "no-existe" }), "CNE", "no-existe");
    er(await send({ idDestinatario: "inactivo" }), "CIN", "inactivo");
    er(await send({ idMonedaOrigen: "EUR" }), "TNE");
    er(await send({ Monto: "0.00" }), "MIN");
    er(await send({ TotalAPagar: "104.99" }), "CCA");
    er(await send({ MontoARecibir: "5925.00" }), "CCA");
    er(await send({ Recibido: "104.99" }), "EIS");
    er(await send({ idForma_Pago: "3", Recibido: "", Referencia: "TRF-1" }), "PNV");
    er(await send({ idForma_Pago: "4", Recibido: "", Referencia: "DEP-1", Verificado: "0" }), "PNV");
    const collector = await login("collector@cyp.local");
    er(await send({ idRemitente: "cli-5", idDestinatario: "cli-1" }, collector), "CFR", "cli-5");
    er(await send({}, await login("supervisora@cyp.local")), "SPE");
    assert.equal((await store.read()).remittances.transfers.length, 0, "nothing was registered by a petition that answered ER");

    // No box in pesos: CNA. Once it is open, the same petition with the same idOperacion registers the send.
    const pesos: Partial<Send> = { idOperacion: randomUUID(), idMonedaOrigen: "DOP", Monto: "1000.00", TotalAPagar: "1050.00", MontoARecibir: "980.00", Recibido: "" };
    er(await send(pesos), "CNA");
    await store.transaction((draft) => { openRemittanceCash(draft, admin, { operatorId: "demo-cashier", currency: "DOP", openingAmount: 0 }, operators); });
    assert.equal(fields((await send(pesos))[2])[1], "ENV00000001");
    assert.equal(fields((await send(pesos))[2])[1], "ENV00000001");
    // A rate that changed after the quote: the amounts no longer match.
    await store.transaction((draft) => { setDailyRate(draft, admin, { currency: "USD", rate: "59.50", purchaseRate: "59.50", saleRate: "60.00", date: businessDate() }); });
    er(await send(), "CCA");
    assert.equal((await store.read()).remittances.transfers.length, 1);
  } finally { await app.close(); }
});

test("recs: the twenty fields, by date and status, newest first, and each user sees what is his", async () => {
  const { app, store, post, get, login } = await open();
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), boss = await login("admin@cyp.local");
    er(await get("recs", cashier), "RNE");
    const first = fields((await post("send", sendBody(cashier, { idRemitente: "cli-1", idDestinatario: "cli-2" })))[2]);
    const second = fields((await post("send", sendBody(boss, { idForma_Pago: "3", Recibido: "", Referencia: "TRF-7", Verificado: "1" })))[2]);
    const own = await get("recs", cashier);
    assert.equal(own.length, 4); assert.equal(own[2], "0");
    const row = fields(own[3]);
    assert.equal(row.length, 20);
    assert.deepEqual(row, [first[0], "ENV00000001", "REC00000001", first[3], first[4], "0", "cli-1", "Colmado La Esquina", "cli-2", "María Rodríguez", "8095550100",
      "2", "100.00", "5.00", "105.00", "1", "5806.50", "1", "", "001-1234567-8"]);
    const everything = (await get("recs", boss))[3].split("!").map(fields);
    assert.deepEqual(everything.map((item) => item[1]), ["ENV00000002", "ENV00000001"], "newest first");
    assert.equal(everything[0][17], "3"); assert.equal(everything[0][0], second[0]);
    assert.equal((await get("recs", await login("supervisora@cyp.local")))[3].split("!").length, 2, "supervision reads every send");
    assert.equal((await get("recs", await login("collector@cyp.local")))[3].split("!").length, 2, "a collector also sees the sends of the clients of his route");
    // The recipient has been paid: status 1 and its date; then the filters by status.
    await store.transaction((draft) => { const paid = draft.remittances.transfers[0]; paid.status = "paid"; paid.paidAt = new Date().toISOString(); paid.paidBy = "demo-admin"; });
    const paid = fields((await get("recs", `${cashier}|||1`))[3]);
    assert.equal(paid[5], "1"); assert.match(paid[18], /^\d{14}$/);
    er(await get("recs", `${cashier}|||0`), "RNE");
    er(await get("recs", `${cashier}|||2`), "RNE");
    assert.equal((await get("recs", `${boss}|||0`))[3].split("!").length, 1);
    assert.equal((await get("recs", `${boss}|||3`))[3].split("!").length, 2);
    // Dates: today by default; a range of 31 days counting both ends; nothing outside.
    const today = businessDate().replaceAll("-", "");
    assert.equal((await get("recs", `${boss}|${today}|${today}`))[3].split("!").length, 2);
    assert.equal((await post("recs", `${boss}|${today}`))[3].split("!").length, 2);
    er(await get("recs", `${boss}|20200101|20200131`), "RNE");
    er(await get("recs", `${boss}|20200101|20200201`), "PIN", "FechaFinal");
    er(await get("recs", `${boss}|20200102|20200101`), "PIN", "FechaFinal");
    er(await get("recs", `${boss}|2020-01-01`), "PIN", "FechaInicial");
    er(await get("recs", `${boss}|20200230`), "PIN", "FechaInicial");
    er(await get("recs", `${boss}|||4`), "PIN", "idEstado");
    er(await get("recs", `${boss}||||0`), "PIN", "Pagina");
    er(await get("recs", `${boss}||||2`), "RNE");
    er(await get("recs", await login("cliente@cyp.local")), "SPE");
  } finally { await app.close(); }
});

test("recs: more than 100 come by pages", async () => {
  const state = fixture(), now = new Date();
  const { app, store, post, get, login } = await open(state);
  try {
    const token = await login("admin@cyp.local");
    const one = fields((await post("send", sendBody(token)))[2]);
    await store.transaction((draft) => {
      const model = draft.remittances.transfers[0];
      for (let index = 2; index <= 130; index++) draft.remittances.transfers.push({ ...structuredClone(model), id: randomUUID(), sequence: index,
        envioReference: `ENV${String(index).padStart(8, "0")}`, reciboReference: `REC${String(index).padStart(8, "0")}`, createdAt: new Date(now.getTime() - index * 1000).toISOString() });
    });
    const first = await get("recs", token);
    assert.equal(first[2], "1"); assert.equal(first[3].split("!").length, 100); assert.equal(fields(first[3].split("!")[0])[0], one[0]);
    const second = await get("recs", `${token}||||2`);
    assert.equal(second[2], "0"); assert.equal(second[3].split("!").length, 30); assert.equal(fields(second[3].split("!").at(-1)!)[1], "ENV00000130");
  } finally { await app.close(); }
});

test("the body is the petition whatever its Content-Type, and the JSON API is the one it was", async () => {
  const { app, login } = await open();
  try {
    const token = await login("admin@cyp.local");
    for (const type of ["application/json", "application/x-www-form-urlencoded", "application/octet-stream", "text/plain", "text", ""]) {
      const reply = await app.inject({ method: "POST", url: "/cyp_quote", payload: `${token}|USD|DOP|100.00`, headers: { "content-type": type } });
      assert.equal(reply.statusCode, 200, type); assert.match(reply.body, /^OK\|\d{14}\|100\.00;5\.00;105\.00;5806\.50;/, type);
    }
    const large = await app.inject({ method: "POST", url: "/cyp_clients", payload: `${token}|${"x".repeat(70000)}`, headers: { "content-type": "text/plain" } });
    assert.equal(large.statusCode, 200); assert.match(large.body, /^ER\|\d{14}\|PIN\|[^|]+\|Parametros$/);
    assert.notEqual((await app.inject({ method: "HEAD", url: `/cyp_logout?${token}` })).statusCode, 200, "a HEAD never runs a petition");
    assert.match((await app.inject({ url: `/cyp_quote?${token}|USD|DOP|100.00` })).body, /^OK|/, "the session is still open");
    assert.equal((await app.inject({ url: "/api/envios" })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/api/auth/login", payload: "admin@cyp.local|x", headers: { "content-type": "text/plain" } })).statusCode, 400);
    const web = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "admin@cyp.local", password: DEMO_PASSWORD } });
    assert.equal(web.statusCode, 200);
    // An idSesion may travel in an address, so it opens the seven petitions and nothing else of the API.
    for (const url of ["/api/auth/me", "/api/snapshot", "/api/envios", "/api/usuarios"]) {
      const refused = await app.inject({ url, headers: { authorization: `Bearer ${token}` } });
      assert.equal(refused.statusCode, 401, url); assert.equal(refused.json().error.code, "UNAUTHORIZED");
    }
    assert.equal((await app.inject({ url: "/api/auth/me", headers: { authorization: `Bearer ${web.json().token}` } })).json().id, "demo-admin");
    assert.match((await app.inject({ url: `/cyp_quote?${web.json().token}|USD|DOP|100.00` })).body, /^OK\|/, "a session of the web is a session");
    assert.equal(Object.keys((await app.inject({ url: "/api/openapi.json" })).json().paths).filter((path) => path.includes("cyp_")).length, 0);
  } finally { await app.close(); }
});

test("public demo: no invitation is asked for, and a header X-CyP-Invitacion that still comes is ignored", async () => {
  const { app, post, get } = await open(fixture(), true);
  try {
    // The invitation of the demo was removed on 20-11-2026: the petitions answer by themselves.
    const login = await post("login", `admin@cyp.local|${DEMO_PASSWORD}`);
    assert.equal(login[0], "OK");
    assert.equal((await get("clients", login[2]))[0], "OK");
    er(await get("noexiste"), "PNE");
    // An application written for the version that asked for it may keep sending the header: nothing changes.
    for (const invitation of ["la-que-tenia-antes", ""]) {
      assert.equal((await post("login", `admin@cyp.local|${DEMO_PASSWORD}`, { "x-cyp-invitacion": invitation }))[0], "OK");
      assert.equal((await get("clients", login[2], { "x-cyp-invitacion": invitation }))[0], "OK");
    }
    // Without a session the JSON API answers what it answers everywhere, no longer the error of the invitation.
    const api = await app.inject({ url: "/api/snapshot" });
    assert.equal(api.statusCode, 401); assert.equal(api.json().error.code, "UNAUTHORIZED");
    // Search engines are still asked to leave the demo out, in the petitions too.
    assert.equal((await app.inject({ url: "/cyp_noexiste" })).headers["x-robots-tag"], "noindex, nofollow");
  } finally { await app.close(); }
});

test("send: the same petition answers the same send after a rate changed and the box was closed, and at the same time", async () => {
  const { app, store, post, login } = await open();
  try {
    const token = await login(DEMO_CASHIER_EMAIL), body = sendBody(token);
    // Twice at once, as when the application repeats because the answer is late: one send.
    const [one, two] = await Promise.all([post("send", body), post("send", body)]);
    assert.equal(one[0], "OK"); assert.equal(one[2], two[2]);
    assert.equal((await store.read()).remittances.transfers.length, 1);
    await store.transaction((draft) => {
      setDailyRate(draft, admin, { currency: "USD", rate: "61.00", purchaseRate: "61.00", saleRate: "62.00", date: businessDate() });
      const cash = draft.remittances.cashSessions.find((row) => row.operatorId === "demo-cashier" && row.currency === "USD")!;
      closeRemittanceCash(draft, admin, cash.id, cashBalance(draft, cash).expected);
    });
    er(await post("send", sendBody(token)), "CCA");
    er(await post("send", sendBody(token, { TotalAPagar: "105.00", MontoARecibir: "5978.00" })), "CNA");
    assert.equal((await post("send", body))[2], one[2], "the registered send, whatever changed afterwards");
    assert.equal((await store.read()).remittances.transfers.length, 1);
  } finally { await app.close(); }
});

test("send: tabs and invisible marks in what the user typed become spaces; an amount of zero to pay never matches", async () => {
  const { app, store, post, get, login } = await open();
  try {
    const token = await login(DEMO_CASHIER_EMAIL), zeroWidth = String.fromCharCode(0x200b);
    const ok = await post("send", sendBody(token, { idForma_Pago: "3", Recibido: "", Referencia: ` TRF\t99${zeroWidth}812 `, Banco: `Banco${zeroWidth}Popular`, Verificado: "1", Nota: "línea\tcon tabulador" }));
    assert.equal(ok[0], "OK", ok.join("|"));
    const saved = (await store.read()).remittances.transfers[0];
    assert.equal(saved.payment?.reference, "TRF 99 812"); assert.equal(saved.payment?.bank, "Banco Popular"); assert.equal(saved.note, "línea con tabulador");
    assert.equal(fields((await get("clients", `${token}|Mar%C3%ADa%09Rodr%C3%ADguez`))[3])[0], "cli-2", "a tab in what is searched is a space");
    er(await post("send", sendBody(token, { TotalAPagar: "0.00" })), "CCA");
    er(await post("send", sendBody(token, { MontoARecibir: "0.00" })), "CCA");
    er(await post("send", sendBody(token, { Recibido: "0.00" })), "EIS");
    er(await get("quote", `${token}|USD|DOP|0.01|2`), "MIN");
    er(await post("send", sendBody(token, { Monto: "0.01", Modo: "2", MontoARecibir: "0.01", TotalAPagar: "0.01" })), "MIN");
  } finally { await app.close(); }
});

test("permissions: asked by name too, so a personalised account gets exactly what it was given", async () => {
  const state = fixture();
  const custom = (id: string, remittancePermissions: string[]) => ({ ...account(id, `${id}@cyp.local`, "cashier"), permissionMode: "custom" as const,
    permissionIds: [1], permissionRevision: 1, remittancePermissions: remittancePermissions as never });
  state.accounts.push(custom("solo-ver", ["remittances.view"]), custom("solo-entregar", ["remittances.receipts"]), account("sin-rol", "sinrol@cyp.local", "undefined"));
  const { app, post, get, login } = await open(state);
  try {
    assert.deepEqual(fields((await post("login", `solo-ver@cyp.local|${DEMO_PASSWORD}`))[3]).slice(2), ["cashier", "0", "1", "0"]);
    assert.deepEqual(fields((await post("login", `solo-entregar@cyp.local|${DEMO_PASSWORD}`))[3]).slice(2), ["cashier", "0", "0", "0"]);
    assert.deepEqual(fields((await post("login", `sinrol@cyp.local|${DEMO_PASSWORD}`))[3]).slice(2), ["undefined", "0", "0", "0"]);
    const viewer = await login("solo-ver@cyp.local"), payer = await login("solo-entregar@cyp.local");
    er(await get("clients", viewer), "SPE");
    er(await get("client", `${viewer}|cli-1`), "SPE");
    er(await get("quote", `${viewer}|USD|DOP|100.00`), "SPE");
    er(await post("send", sendBody(viewer)), "SPE");
    er(await get("recs", viewer), "RNE");
    for (const command of ["clients", "recs"]) er(await get(command, payer), "SPE");
    er(await get("recs", await login("sinrol@cyp.local")), "SPE");
  } finally { await app.close(); }
});

test("a collector made inactive is told so in every petition but can still close his session", async () => {
  const { app, store, get, login } = await open();
  try {
    const token = await login("collector@cyp.local");
    assert.equal((await get("clients", token))[0], "OK");
    await store.transaction((draft) => { draft.collectors.find((row) => row.id === "col-1")!.active = false; });
    for (const command of ["clients", "recs"]) er(await get(command, token), "CBI");
    er(await get("quote", `${token}|USD|DOP|100.00`), "CBI");
    assert.equal((await get("logout", token))[0], "OK");
  } finally { await app.close(); }
});

test("a failure of the central that is not a rule answers EIC with a reference, and nothing of its inside", async () => {
  class Failing extends MemoryStore { broken = false; override async read() { if (this.broken) throw new Error("connection refused 10.0.0.7:5432 secreto"); return super.read(); } }
  const store = new Failing(fixture());
  const app = await buildApp({ store, demo: true, secret, origins: [], collectorUrl: "http://127.0.0.1:5174" });
  const logged: unknown[][] = [], original = console.error;
  try {
    const token = (await app.inject({ method: "POST", url: "/cyp_login", payload: `admin@cyp.local|${DEMO_PASSWORD}` })).body.split("|")[2];
    store.broken = true; console.error = (...values: unknown[]) => { logged.push(values); };
    const reply = await app.inject({ url: `/cyp_clients?${token}` });
    assert.equal(reply.statusCode, 200);
    const parts = reply.body.split("|");
    er(parts, "EIC"); assert.match(parts[3], /Referencia para soporte: [A-Za-z0-9_-]+$/); assert.ok(!reply.body.includes("10.0.0.7"));
    assert.equal(logged.length, 1, "the cause stays in the log of the server");
    // The sign-in too, with the percentages it reads at the end.
    const login = (await app.inject({ method: "POST", url: "/cyp_login", payload: `admin@cyp.local|${DEMO_PASSWORD}` })).body.split("|");
    er(login, "EIC"); assert.ok(!login.join("|").includes("10.0.0.7"));
  } finally { console.error = original; await app.close(); }
});

test("recs: the day of a send is the one of the Dominican Republic, not the one of UTC", async () => {
  const { app, store, post, get, login } = await open();
  try {
    const token = await login("admin@cyp.local");
    await post("send", sendBody(token));
    // Ten at night of the 9th of March in Santo Domingo is already the 10th in UTC.
    await store.transaction((draft) => { draft.remittances.transfers[0].createdAt = "2026-03-10T02:00:00.000Z"; });
    const found = await get("recs", `${token}|20260309|20260309`);
    assert.equal(fields(found[3])[4], "20260309220000");
    er(await get("recs", `${token}|20260310|20260310`), "RNE");
    er(await get("recs", token), "RNE");
  } finally { await app.close(); }
});

test("sign-in as the other party's application calls it: p= before the data and its version after them", async () => {
  const { app, store, post, get } = await open();
  const sessions = async () => (await store.read()).adminTools!.sessions.length;
  try {
    const before = await sessions();
    const ok = await get("login", `p=${encodeURIComponent(`admin@cyp.local|${DEMO_PASSWORD}|3.0`)}`);
    assert.equal(ok.length, 6); assert.equal(ok[0], "OK"); assert.deepEqual(fields(ok[3]), ["demo-admin", "Administración", "admin", "1", "1", "1"]);
    assert.equal(ok[5], "5.00;2.00;0.00");
    assert.equal(await sessions(), before + 1, "two readings of the password, one session");
    assert.equal((await get("clients", `p=${ok[2]}|Colmado|3.0`))[0], "OK", "that session, called the same way");
    // The version without the prefix, and by POST: it is a datum, not a part of the address.
    assert.equal((await get("login", encodeURIComponent(`admin@cyp.local|${DEMO_PASSWORD}|1.14`)))[0], "OK");
    assert.equal((await post("login", `admin@cyp.local|${DEMO_PASSWORD}|10.2.1`))[0], "OK");
    // A password may hold pipes, with a version after it or with an end that reads as one.
    assert.equal((await get("login", `p=${encodeURIComponent("pipes@cyp.local|Clave|con!pipes;y@signos 2026|3.0")}`))[0], "OK");
    assert.equal((await get("login", `p=${encodeURIComponent(`version@cyp.local|${PIPE_AND_NUMBER}`)}`))[0], "OK");
    const second = await get("login", `p=${encodeURIComponent(`version@cyp.local|${PIPE_AND_NUMBER}|3.0`)}`);
    assert.equal(second[0], "OK"); assert.equal(second.length, 6); assert.equal(second[5], "5.00;2.00;0.00");
    // A wrong password is one answer, UCI, whichever way it is read; a version is not a password.
    er(await get("login", `p=${encodeURIComponent("admin@cyp.local|otra-clave|3.0")}`), "UCI");
    er(await get("login", `p=${encodeURIComponent("admin@cyp.local||3.0")}`), "PIN", "Clave");
    er(await post("login", `p=admin@cyp.local|${DEMO_PASSWORD}`), "PIN", "Parametros");
  } finally { await app.close(); }
});

test("a wrong password that is long: the second reading does not fit, and the answer is still UCI", async () => {
  const { app, get } = await open();
  try {
    er(await get("login", `p=${encodeURIComponent(`admin@cyp.local|${"x".repeat(198)}|3.0`)}`), "UCI");
    er(await get("login", `p=${encodeURIComponent(`admin@cyp.local|${"x".repeat(201)}|3.0`)}`), "PIN", "Clave");
  } finally { await app.close(); }
});

test("the other petitions with p= and with the version: the same answers as without them", async () => {
  const { app, get, login } = await open();
  const data = (parts: string[]) => parts.slice(2).join("|");
  try {
    const token = await login("admin@cyp.local");
    // Listado de Clientes: optional data left out, some of them, all of them.
    const all = await get("clients", token), found = await get("clients", `${token}|Colmado`);
    assert.equal(all[0], "OK"); assert.equal(found[0], "OK"); assert.notEqual(data(found), data(all));
    assert.equal(data(await get("clients", `p=${token}|3.0`)), data(all));
    assert.equal(data(await get("clients", `p=${token}|Colmado|3.0`)), data(found));
    assert.equal(data(await get("clients", `p=${token}|Colmado|1|3.0`)), data(found));
    assert.equal(data(await get("clients", `p=${token}|Colmado|1|0|3.0`)), data(found));
    // A text that is a dotted number is searched when it is not the last datum.
    er(await get("clients", `p=${token}|3.0|1`), "CNE");
    er(await get("clients", `p=${token}|Colmado|1|0|de más`), "PIN", "Parametros");
    er(await get("clients", `p=${token}|Colmado|1|0|x|3.0`), "PIN", "Parametros");
    // Datos del Cliente and Cotizar Envío: the amount in last place is the amount.
    const client = await get("client", `${token}|cli-2`);
    assert.equal(client[0], "OK"); assert.equal(data(await get("client", `p=${token}|cli-2|3.0`)), data(client));
    const quote = await get("quote", `${token}|USD|DOP|100.00`);
    assert.match(data(quote), /^100\.00;5\.00;105\.00;5806\.50;/);
    assert.equal(data(await get("quote", `p=${token}|USD|DOP|100.00`)), data(quote));
    assert.equal(data(await get("quote", `p=${token}|USD|DOP|100.00|3.0`)), data(quote));
    assert.equal(data(await get("quote", `p=${token}|USD|DOP|100.00|0|3.0`)), data(quote));
    assert.match(data(await get("quote", `p=${token}|USD|DOP|105.00|1|3.0`)), /^100\.00;5\.00;105\.00;/);
    // Listado de Recibos and Cerrar Sesión.
    assert.equal((await get("recs", `p=${token}|3.0`))[2], (await get("recs", token))[2]);
    assert.equal((await get("logout", `p=${token}|3.0`))[0], "OK");
    er(await get("clients", `p=${token}`), "SNA");
  } finally { await app.close(); }
});

test("send with p= and the version: one send, and without them it is the same petition", async () => {
  const { app, store, post, get, login } = await open();
  const sends = async () => (await store.read()).remittances.transfers;
  try {
    const token = await login(DEMO_CASHIER_EMAIL);
    const petition = sendBody(token, { Nota: "Con la versión detrás" });
    const ok = await get("send", `p=${encodeURIComponent(`${petition}|3.0`)}`);
    assert.equal(ok.length, 3); assert.equal(ok[0], "OK"); assert.equal(fields(ok[2])[1], "ENV00000001");
    assert.equal((await sends())[0].note, "Con la versión detrás");
    // The same data without the prefix, without the version, by POST and with another version: the send registered.
    assert.equal((await get("send", encodeURIComponent(petition)))[2], ok[2]);
    assert.equal((await post("send", petition))[2], ok[2]);
    assert.equal((await post("send", `${petition}|3.1`))[2], ok[2]);
    assert.equal((await sends()).length, 1);
    // Sixteen data and nothing else: a Nota that is a number is the Nota.
    const amount = await post("send", sendBody(token, { Nota: "150.00" }));
    assert.equal(amount[0], "OK"); assert.equal((await sends())[1].note, "150.00");
    // The document asks for the sixteen data always. With fifteen and the version there are sixteen again, and the
    // last one is taken for the Nota: it is seen the first time it is tried, and no amount depends on it.
    const fifteen = sendBody(token).split("|").slice(0, 15).join("|");
    assert.equal((await post("send", `${fifteen}|3.0`))[0], "OK"); assert.equal((await sends())[2].note, "3.0");
    er(await post("send", fifteen), "PIN", "Parametros");
    er(await post("send", `${petition}|3.0|3.0`), "PIN", "Parametros");
  } finally { await app.close(); }
});

test("clients 0.6 and 0.8: phone and address in the list, and the idCliente wherever a client comes in or goes out", async () => {
  const state = fixture();
  const long = "7b1d9c44-2e6f-4a83-b0c5-91e2d3f4a567", far = "3f6c1e0a-9b2d-4c7e-8a51-0d2f6b7c9e14";
  state.clients.push(
    { ...state.clients[0], id: long, code: "8095551234", name: "Zulema Corta", internalIdentification: "INT00000012", phone: "", cellular: "829-555-0199",
      address: "Calle 8; casa 3\nSantiago | RD", preferredCurrency: "EUR" },
    { ...state.clients[0], id: far, code: "CLI00000024", name: "Zoilo Corto", internalIdentification: "INT00000047", phone: "8095550124", cellular: "8295550124", address: "", routeId: "route-3" },
    { ...state.clients[0], id: randomUUID(), code: "INA-2", name: "Zenón Corto", internalIdentification: "INT00000030", active: false });
  const { app, store, post, get, login } = await open(state);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL);
    // The list: six fields since 0.10, the phone the web shows (the cellular when there is no phone) and the address in one line.
    assert.deepEqual((await get("clients", `${cashier}|cort`))[3].split("!").map(fields), [
      ["47", "CLI00000024", "Zoilo Corto", "", "8095550124", ""],
      ["12", "8095551234", "Zulema Corta", "", "829-555-0199", "Calle 8  casa 3 Santiago   RD"]]);
    // A client without an internal identification keeps its id.
    assert.deepEqual(fields((await get("clients", `${cashier}|CL-0002`))[3]), ["cli-2", "CL-0002", "María Rodríguez", "001-1234567-8", "8095550100", "Calle 5 #12, Santiago"]);
    // The internal identification is searched too, and its number is the idCliente that comes back (0.8).
    assert.equal(fields((await get("clients", `${cashier}|INT00000012`))[3])[0], "12");
    // Datos del Cliente: by the number, the internal identification and the long id of before; the number comes back, with
    // the currency of the client.
    const expected = ["12", "8095551234", "Zulema Corta", "", "", "829-555-0199", "Calle 8  casa 3 Santiago   RD", "3"];
    assert.deepEqual(fields((await get("client", `${cashier}|12`))[2]), expected);
    assert.deepEqual(fields((await get("client", `${cashier}|INT00000012`))[2]), expected);
    assert.deepEqual(fields((await get("client", `${cashier}|${long}`))[2]), expected);
    // The Dato of an error is the idCliente as it came; the idCliente is taken letter by letter.
    er(await get("client", `${cashier}|INT00000099`), "CNE", "INT00000099");
    er(await get("client", `${cashier}|INT00000030`), "CIN", "INT00000030");
    er(await get("client", `${cashier}|int00000012`), "CNE", "int00000012");
    const collector = await login("collector@cyp.local");
    er(await get("client", `${collector}|INT00000047`), "CFR", "INT00000047");
    er(await post("send", sendBody(collector, { idRemitente: "INT00000047", idDestinatario: "cli-1" })), "CFR", "INT00000047");
    // The same client by its two ids is the same client, and two equal texts that are nobody's are MCL as before.
    er(await post("send", sendBody(cashier, { idRemitente: "INT00000012", idDestinatario: long })), "MCL");
    er(await post("send", sendBody(cashier, { idRemitente: "no-existe", idDestinatario: "no-existe" })), "MCL");
    er(await post("send", sendBody(cashier, { idRemitente: "INT00000012", idDestinatario: "INT00000099" })), "CNE", "INT00000099");
    // Registering with the short ids registers those two clients, and the receipts give the short ids back.
    const idOperacion = randomUUID();
    const body = sendBody(cashier, { idOperacion, idRemitente: "INT00000012", idDestinatario: "INT00000047" });
    const sent = await post("send", body);
    assert.equal(sent[0], "OK", sent.join("|"));
    const transfers = (await store.read()).remittances.transfers;
    assert.deepEqual([transfers.at(-1)!.senderClientId, transfers.at(-1)!.recipientClientId], [long, far]);
    const row = fields((await get("recs", cashier))[3]);
    assert.deepEqual([row[6], row[7], row[8], row[9]], ["12", "Zulema Corta", "47", "Zoilo Corto"]);
    // The same petition again is the same send, also when the recipient has been deactivated since.
    await store.transaction((saved) => { saved.clients.find((client) => client.id === far)!.active = false; });
    assert.deepEqual((await post("send", body)).slice(2), sent.slice(2));
    // The same idOperacion with the other form of the ids is not the same petition: OPD, and no second send.
    er(await post("send", sendBody(cashier, { idOperacion, idRemitente: long, idDestinatario: far })), "OPD", fields(sent[2])[1]);
    assert.equal((await store.read()).remittances.transfers.length, transfers.length);
    // A long id of before 0.6 still registers.
    assert.equal((await post("send", sendBody(cashier, { idRemitente: long, idDestinatario: "cli-2" })))[0], "OK");
  } finally { await app.close(); }
});

test("pend and pay 0.7: the pending sends an account may deliver, and a delivery that is made once", async () => {
  const state = fixture(), now = new Date();
  state.accounts.push(account("caja-2", "caja2@cyp.local", "cashier"), account("caja-3", "caja3@cyp.local", "cashier"), account("caja-4", "caja4@cyp.local", "cashier"));
  // Who delivers needs his box in the currency the recipient receives, with funds: caja-3 has none and caja-4 has it empty.
  for (const [operatorId, openingAmount] of [["demo-admin", 2_000_000], ["demo-collector", 2_000_000], ["demo-cashier", 2_000_000], ["caja-2", 2_000_000], ["caja-4", 0]] as const)
    openRemittanceCash(state, admin, { operatorId, currency: "DOP", openingAmount }, operators, now);
  const { app, store, post, get, login } = await open(state);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), boss = await login("admin@cyp.local"), second = await login("caja2@cyp.local");
    er(await get("pend", second), "RNE");
    const one = fields((await post("send", sendBody(cashier, { idRemitente: "cli-1", idDestinatario: "cli-2" })))[2]);
    const sendOperation = randomUUID();
    assert.equal((await post("send", sendBody(boss, { idOperacion: sendOperation })))[0], "OK");
    // Envíos por Entregar: a Cajero sees every pending send, newest first, with the record of Listado de Recibos.
    const all = (await get("pend", second))[3].split("!").map(fields);
    assert.deepEqual(all.map((row) => row[1]), ["ENV00000002", "ENV00000001"]);
    assert.ok(all.every((row) => row.length === 20 && row[5] === "0" && row[18] === ""));
    assert.equal(all[1][19], "001-1234567-8", "the identification of the recipient, from the copy saved in the send");
    for (const text of ["ENV00000001", "rec00000001", one[3], "maria RODRIGUEZ", "001-1234567-8", "00112345678"])
      assert.deepEqual((await get("pend", `${second}|${encodeURIComponent(text)}`))[3].split("!").map((row) => fields(row)[1]), ["ENV00000001"], text);
    assert.equal((await get("pend", `${second}|8095550100`))[3].split("!").length, 2, "the phone of the recipient, with digits only");
    er(await get("pend", `${second}|nadie`), "RNE");
    er(await get("pend", `${second}||2`), "RNE");
    er(await get("pend", `${second}|x|0`), "PIN", "Pagina");
    er(await get("pend", `${second}|x|1|cli-2|de más`), "PIN", "Parametros");
    // Supervision sees them and cannot deliver; a collector sees those whose recipient is of his route.
    const supervisor = await login("supervisora@cyp.local"), collector = await login("collector@cyp.local");
    assert.equal((await get("pend", supervisor))[3].split("!").length, 2);
    assert.deepEqual((await get("pend", collector))[3].split("!").map((row) => fields(row)[1]), ["ENV00000001"]);
    er(await get("pend", await login("cliente@cyp.local")), "SPE");
    const payBody = (token: string, numEnvio: string, amount = "5806.50", idOperacion: string = randomUUID()) => `${token}|${idOperacion}|${numEnvio}|${amount}`;
    const paidEvents = async () => (await store.read()).remittances.events.filter((event) => event.type === "paid").length;
    er(await post("pay", payBody(supervisor, "ENV00000001")), "SPE");
    // Entregar Envío: what is written wrong, a send that is not there and an amount that is not the one of the send.
    er(await post("pay", `${second}|con espacio|ENV00000001|5806.50`), "PIN", "idOperacion");
    er(await post("pay", payBody(second, "")), "PIN", "NumEnvio");
    er(await post("pay", payBody(second, "env00000001")), "PIN", "NumEnvio");
    er(await post("pay", payBody(second, "ENV00000001", "5806,50")), "PIN", "MontoARecibir");
    er(await post("pay", `${second}|${randomUUID()}|ENV00000001`), "PIN", "MontoARecibir");
    er(await post("pay", `${payBody(second, "ENV00000001")}|de más`), "PIN", "Parametros");
    er(await post("pay", payBody(second, "ENV00000099")), "ENE", "ENV00000099");
    // An idOperacion is used up only by an OK: the one of a refused delivery serves for the delivery that follows.
    const idOperacion = randomUUID();
    er(await post("pay", payBody(second, "ENV00000001", "5806.51", idOperacion)), "MNC", "ENV00000001");
    // The idOperacion of a send is never taken for a delivery: the answer names the send it registered.
    er(await post("pay", payBody(boss, "ENV00000001", "5806.50", sendOperation)), "OPD", "ENV00000002");
    assert.equal(await paidEvents(), 0, "a petition that is refused delivers nothing");
    // The delivery: the send is paid by who asked, and what the recipient receives leaves his box.
    const delivered = await post("pay", payBody(second, "ENV00000001", "5806.50", idOperacion));
    assert.equal(delivered.length, 3); assert.equal(delivered[0], "OK", delivered.join("|"));
    const row = fields(delivered[2]);
    assert.equal(row.length, 20);
    assert.deepEqual([row[0], row[1], row[5], row[16]], [one[0], "ENV00000001", "1", "5806.50"]); assert.match(row[18], /^\d{14}$/);
    assert.deepEqual([row[11], row[15]], ["2", "1"], "the currencies by their number (0.11)");
    const after = await store.read(), paid = after.remittances.transfers.find((transfer) => transfer.envioReference === "ENV00000001")!;
    assert.deepEqual([paid.status, paid.paidBy], ["paid", "caja-2"]);
    const box = after.remittances.cashSessions.find((cash) => cash.operatorId === "caja-2" && cash.currency === "DOP")!;
    assert.equal(cashBalance(after, box).expected, 2_000_000 - 580_650);
    assert.ok(after.adminTools!.traces.some((trace) => trace.resource === "/cyp_pay" && trace.resourceId === paid.id));
    // The same petition again, because its answer was lost: the same answer, by POST or as the application calls.
    assert.deepEqual((await post("pay", payBody(second, "ENV00000001", "5806.50", idOperacion))).slice(2), delivered.slice(2));
    assert.deepEqual((await get("pay", `p=${payBody(second, "ENV00000001", "5806.50", idOperacion)}|3.0`)).slice(2), delivered.slice(2));
    assert.equal(await paidEvents(), 1, "nothing leaves the box twice");
    // Another attempt is not a repetition: the send is no longer pending, whoever asks.
    er(await post("pay", payBody(second, "ENV00000001")), "ENP", "1");
    er(await post("pay", payBody(cashier, "ENV00000001")), "ENP", "1");
    // The idOperacion of a delivery is of that delivery only, also against a send.
    er(await post("pay", payBody(second, "ENV00000002", "5806.50", idOperacion)), "OPD", "ENV00000001");
    er(await post("send", sendBody(second, { idOperacion })), "OPD", "ENV00000001");
    // A Cajero stops seeing a send another one delivered: he is told it is delivered, not that it does not exist.
    assert.equal((await get("pay", `${payBody(cashier, "ENV00000002")}`))[0], "OK");
    er(await post("pay", payBody(second, "ENV00000002")), "ENP", "1");
    er(await get("pend", second), "RNE");
    // A collector delivers to the recipients of his route only; the box is the one of the currency that is received.
    const three = fields((await post("send", sendBody(collector, { idRemitente: "cli-1", idDestinatario: "cli-5" })))[2]);
    er(await post("pay", payBody(collector, three[1])), "CFR", "cli-5");
    er(await post("pay", payBody(await login("caja3@cyp.local"), three[1])), "CNA", "1");
    er(await post("pay", payBody(await login("caja4@cyp.local"), three[1])), "CSF", "1");
    await store.transaction((draft) => {
      const cancelled = draft.remittances.transfers.find((transfer) => transfer.envioReference === three[1])!;
      cancelled.status = "cancelled"; cancelled.cancelledAt = new Date().toISOString(); cancelled.cancelledBy = "demo-admin";
    });
    er(await post("pay", payBody(second, three[1])), "ENP", "2");
    assert.equal(await paidEvents(), 2);
  } finally { await app.close(); }
});

test("idCliente 0.8: the number of the internal identification out and in, and the sends to one recipient", async () => {
  const state = fixture(), now = new Date(), long = randomUUID();
  state.clients.push(
    { ...state.clients[0], id: long, code: "CLI00000012", name: "Numa Uno", internalIdentification: "INT00000031", identification: "402-1234567-8" },
    { ...state.clients[0], id: randomUUID(), code: "NUM-0", name: "Numa Dos", internalIdentification: "INT00000000" },
    // Two with the same number cannot be made by the central: if they came, each goes out as it is and the number is nobody's.
    { ...state.clients[0], id: randomUUID(), code: "DUP-A", name: "Numa Tres", internalIdentification: "INT00000077" },
    { ...state.clients[0], id: randomUUID(), code: "DUP-B", name: "Numa Cuatro", internalIdentification: "INT000000077" });
  openRemittanceCash(state, admin, { operatorId: "demo-cashier", currency: "DOP", openingAmount: 2_000_000 }, operators, now);
  const { app, store, post, get, login } = await open(state);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL);
    assert.deepEqual((await get("clients", `${cashier}|numa`))[3].split("!").map((row) => [fields(row)[2], fields(row)[0]]),
      [["Numa Cuatro", "INT000000077"], ["Numa Dos", "0"], ["Numa Tres", "INT00000077"], ["Numa Uno", "31"]]);
    // The same client by its number, its internal identification and its long id; the number always comes back.
    for (const id of ["31", "INT00000031", long]) assert.equal(fields((await get("client", `${cashier}|${id}`))[2])[0], "31", id);
    assert.equal(fields((await get("client", `${cashier}|0`))[2])[2], "Numa Dos");
    // Only as it goes out: with zeros in front it is no number; a number of nobody, an ambiguous one and the digits of the
    // Codigo are CNE, with the text as it came.
    for (const id of ["0031", "99", "77", "12"]) er(await get("client", `${cashier}|${id}`), "CNE", id);
    assert.equal(fields((await get("client", `${cashier}|INT000000077`))[2])[2], "Numa Cuatro");
    // Registering with the number registers that client; the same idOperacion with the INT is another petition: OPD.
    const idOperacion = randomUUID();
    const sent = await post("send", sendBody(cashier, { idOperacion, idRemitente: "31", idDestinatario: "cli-2" }));
    assert.equal(sent[0], "OK", sent.join("|"));
    assert.equal((await store.read()).remittances.transfers.at(-1)!.senderClientId, long);
    er(await post("send", sendBody(cashier, { idOperacion, idRemitente: "INT00000031", idDestinatario: "cli-2" })), "OPD", fields(sent[2])[1]);
    er(await post("send", sendBody(cashier, { idRemitente: "31", idDestinatario: long })), "MCL");
    const receipt = fields((await get("recs", cashier))[3]);
    assert.deepEqual([receipt[6], receipt[8]], ["31", "cli-2"]);
    // Envíos por Entregar by the idCliente of the recipient: only the sends to that person, one record each.
    for (const sender of ["cli-2", "cli-1"]) assert.equal((await post("send", sendBody(cashier, { idRemitente: sender, idDestinatario: "31" })))[0], "OK");
    const toHim = (await get("pend", `${cashier}||1|31`))[3].split("!").map(fields);
    assert.deepEqual(toHim.map((row) => [row[1], row[8], row[19]]), [["ENV00000003", "31", "402-1234567-8"], ["ENV00000002", "31", "402-1234567-8"]]);
    assert.equal((await get("pend", `${cashier}|${encodeURIComponent("402-1234567-8")}`))[3].split("!").length, 2, "by the cédula, the same two sends");
    assert.equal((await get("pend", `${cashier}|ENV00000003|1|INT00000031`))[3].split("!").length, 1, "Texto and idDestinatario together");
    assert.equal((await get("pend", `${cashier}||1|31|3.0`))[3].split("!").length, 2, "with the version of the application after it");
    er(await get("pend", `${cashier}||1|99`), "CNE", "99");
    er(await get("pend", `${cashier}||1|cli-1`), "RNE");
    // A delivery repeated gives the record made again, with the idCliente of today, not the text saved the first time.
    const payOperation = randomUUID(), payment = `${cashier}|${payOperation}|ENV00000002|5806.50`;
    const paid = await post("pay", payment);
    assert.equal(paid[0], "OK", paid.join("|"));
    assert.equal(fields(paid[2])[8], "31");
    await store.transaction((draft) => {
      const row = draft.idempotency.find((item) => item.id.endsWith(`:${payOperation}`))!;
      (row.response as { envio: string }).envio = "de-antes";
    });
    assert.deepEqual((await post("pay", payment)).slice(2), paid.slice(2));
  } finally { await app.close(); }
});

test("0.9: the exact search of clients and of sends to deliver, and Monedas and Tasas apart, the rates Cotizar uses", async () => {
  const state = fixture(), now = new Date(), date = businessDate(now), day = date.replace(/-/g, "");
  state.clients.push(
    { ...state.clients[0], id: randomUUID(), code: "CLI00000012", name: "Exacta Uno", internalIdentification: "INT00000031", identification: "402-1234567-8",
      phone: "+1 (809) 777-4321", cellular: "" },
    { ...state.clients[0], id: randomUUID(), code: "EX-2", name: "Exacta Dos", internalIdentification: "INT00000012", identification: "PA123456",
      phone: "", cellular: "829-333-1111" });
  // A former single rate: it is the purchase and the sale.
  setDailyRate(state, admin, { currency: "EUR", rate: "64.10", date }, now);
  const { app, post, get, login } = await open(state);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL);
    const names = async (text: string) => {
      const parts = await get("clients", `${cashier}|${encodeURIComponent(text)}`);
      return parts[0] === "OK" ? parts[3].split("!").map((row) => fields(row)[2]) : parts[2];
    };
    // Only digits never bring clients by pieces: 0000 is inside every INT000000xx, and now it brings nobody.
    assert.equal(await names("0000"), "CNE");
    // An idCliente whole: 12 is the client whose idCliente is 12, not the one whose code ends in 12; the code, whole.
    for (const [text, name] of [["31", "Exacta Uno"], ["12", "Exacta Dos"], ["INT00000031", "Exacta Uno"], ["cli00000012", "Exacta Uno"]])
      assert.deepEqual(await names(text), [name], text);
    // The cédula or the passport, whole, with or without hyphens, in any case; a piece of it, nothing.
    for (const [text, name] of [["402-1234567-8", "Exacta Uno"], ["40212345678", "Exacta Uno"], ["pa123456", "Exacta Dos"]])
      assert.deepEqual(await names(text), [name], text);
    assert.equal(await names("4021234567"), "CNE");
    // A phone, by its end and from 7 digits, with or without the country code on either side; fewer digits, nothing.
    for (const text of ["8097774321", "7774321", "18097774321", "809-777-4321"]) assert.deepEqual(await names(text), ["Exacta Uno"], text);
    assert.deepEqual(await names("+1 829 333 1111"), ["Exacta Dos"]);
    assert.equal(await names("4321"), "CNE");
    // With a letter, every word inside the code or the name, as before.
    assert.deepEqual(await names("exacta"), ["Exacta Dos", "Exacta Uno"]);
    assert.deepEqual(await names("ex-"), ["Exacta Dos"]);
    assert.deepEqual(await names("exacta cli00000012"), ["Exacta Uno"]);
    // Envíos por Entregar, the same rule: the numbers of a send whole, and 0000 brings nothing.
    const sent = fields((await post("send", sendBody(cashier, { idRemitente: "cli-1", idDestinatario: "31" })))[2]);
    const sends = async (text: string) => {
      const parts = await get("pend", `${cashier}|${encodeURIComponent(text)}`);
      return parts[0] === "OK" ? parts[3].split("!").map((row) => fields(row)[1]) : parts[2];
    };
    for (const text of [sent[1], sent[2].toLowerCase(), sent[3], "40212345678", "7774321", "exacta uno"]) assert.deepEqual(await sends(text), [sent[1]], text);
    for (const text of ["0000", sent[1].slice(0, 8), "4021234567"]) assert.equal(await sends(text), "RNE", text);
    // Listado de Monedas: the three, in the order of the central.
    assert.deepEqual((await get("currencies", cashier))[2].split("!").map(fields), [["1", "Peso Dominicano", "DOP"], ["2", "Dólar Americano", "USD"], ["3", "Euro", "EUR"]]);
    assert.equal((await get("currencies", `p=${cashier}|3.0`))[2].split("!").length, 3);
    // Tasas Vigentes: purchase, sale and the date of each rate in force, and when it was changed; the peso is 1.
    const listed = (await get("rates", cashier))[2].split("!").map(fields);
    assert.deepEqual(listed.map((row) => row.slice(0, 4)), [["1", "1.000000", "1.000000", day], ["2", "59.250000", "60.000000", day], ["3", "64.100000", "64.100000", day]]);
    assert.deepEqual(listed.map((row) => /^\d{14}$/.test(row[4])), [false, true, true]);
    assert.equal(listed[0][4], "", "the peso without a rate of its own was never changed");
    assert.deepEqual(fields((await get("rates", `p=${cashier}|USD|3.0`))[2]), listed[1]);
    // The same rates Cotizar uses: the purchase of the currency the sender pays, the sale of the one the recipient receives.
    const quoted = fields((await get("quote", `${cashier}|USD|EUR|100.00`))[2]);
    assert.deepEqual([quoted[6], quoted[7]], ["59.250000", "64.100000"]);
    er(await get("rates", `${cashier}|GBP`), "PIN", "idMoneda");
    er(await get("rates", `${cashier}|usd`), "PIN", "idMoneda");
    er(await get("rates", `${cashier}|USD|x`), "PIN", "Parametros");
    er(await get("currencies", `${cashier}|x`), "PIN", "Parametros");
    // Supervision may read the currencies (it sees sends) and not the rates (it does not quote); a client role, neither.
    const supervisor = await login("supervisora@cyp.local"), client = await login("cliente@cyp.local");
    assert.equal((await get("currencies", supervisor))[0], "OK");
    er(await get("rates", supervisor), "SPE");
    er(await get("currencies", client), "SPE");
    er(await get("currencies", "esto-no-es-una-sesion"), "SNE");
  } finally { await app.close(); }
  // A currency without a rate in force is left out of the list, and asked for alone it is TNE with the currency.
  const plain = await open();
  try {
    const cashier = await plain.login(DEMO_CASHIER_EMAIL);
    assert.deepEqual((await plain.get("rates", cashier))[2].split("!").map((row) => fields(row)[0]), ["1", "2"]);
    er(await plain.get("rates", `${cashier}|EUR`), "TNE", "EUR");
  } finally { await plain.app.close(); }
});

test("0.10: the Identificacion in the fourth place of the Listado de Clientes, and never an internal identification", async () => {
  const state = fixture();
  state.clients.push(
    { ...state.clients[0], id: randomUUID(), code: "ID-1", name: "Ident Uno", internalIdentification: "INT00000009", identification: "054-2205445-1",
      phone: "8092201111", cellular: "", address: "Calle Las Damas 18" },
    // The web copies the internal identification into the cédula of a client created without one: it is not a cédula.
    { ...state.clients[0], id: randomUUID(), code: "ID-2", name: "Ident Dos", internalIdentification: "INT00000010", identification: "INT00000010",
      phone: "", cellular: "", address: "" },
    // A real document that only looks like one stays.
    { ...state.clients[0], id: randomUUID(), code: "ID-3", name: "Ident Tres", internalIdentification: "INT00000011", identification: "INT12345678",
      phone: "", cellular: "", address: "" });
  const { app, post, get, login } = await open(state);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL);
    // As the application asked: ID CLIENTE;CODIGO;NOMBRE;IDENTIFICACION;TELEFONO;DIRECCION.
    assert.deepEqual((await get("clients", `${cashier}|ident`))[3].split("!").map(fields), [
      ["10", "ID-2", "Ident Dos", "", "", ""],
      ["11", "ID-3", "Ident Tres", "INT12345678", "", ""],
      ["9", "ID-1", "Ident Uno", "054-2205445-1", "8092201111", "Calle Las Damas 18"]]);
    assert.ok((await get("clients", cashier))[3].split("!").every((row) => fields(row).length === 6), "every record with six fields");
    // Datos del Cliente and the record of a send say the same.
    assert.equal(fields((await get("client", `${cashier}|10`))[2])[3], "");
    assert.equal(fields((await get("client", `${cashier}|9`))[2])[3], "054-2205445-1");
    assert.equal((await post("send", sendBody(cashier, { idRemitente: "cli-1", idDestinatario: "10" })))[0], "OK");
    assert.equal(fields((await get("recs", cashier))[3])[19], "");
  } finally { await app.close(); }
});

test("0.11: the idMoneda is a number, 1 DOP, 2 USD and 3 EUR, out everywhere, and in with the code of before too", async () => {
  const state = fixture(), now = new Date();
  setDailyRate(state, admin, { currency: "EUR", rate: "64.10", date: businessDate(now) }, now);
  Object.assign(state.clients.find((row) => row.id === "cli-5")!, { preferredCurrency: "EUR" });
  const { app, post, get, login } = await open(state);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL);
    // Listado de Monedas: the number first, the Nombre where it was, the code at the end.
    assert.deepEqual((await get("currencies", cashier))[2].split("!").map(fields),
      [["1", "Peso Dominicano", "DOP"], ["2", "Dólar Americano", "USD"], ["3", "Euro", "EUR"]]);
    // Tasas Vigentes: by the number or by the code, the same answer, with the number first.
    const rates = (await get("rates", cashier))[2].split("!").map(fields);
    assert.deepEqual(rates.map((row) => row[0]), ["1", "2", "3"]);
    for (const [id, code, at] of [["1", "DOP", 0], ["2", "USD", 1], ["3", "EUR", 2]] as const) {
      assert.deepEqual(fields((await get("rates", `${cashier}|${id}`))[2]), rates[at], id);
      assert.deepEqual(fields((await get("rates", `p=${cashier}|${id}|3.0`))[2]), rates[at], id);
      assert.deepEqual(fields((await get("rates", `${cashier}|${code}`))[2]), rates[at], code);
    }
    // Cotizar: by the numbers or by the codes, the same quote.
    const byCode = (await get("quote", `${cashier}|USD|EUR|100.00`))[2];
    assert.equal((await get("quote", `${cashier}|2|3|100.00`))[2], byCode);
    assert.equal((await get("quote", `p=${cashier}|2|EUR|100.00|0|3.0`))[2], byCode);
    // Anything else is no currency: PIN with the name of the datum. An empty idMoneda is still all the rates.
    for (const value of ["01", "0", "4", "usd", "constructor", "__proto__", "toString"]) {
      er(await get("quote", `${cashier}|${value}|1|100.00`), "PIN", "idMonedaOrigen");
      er(await get("rates", `${cashier}|${value}`), "PIN", "idMoneda");
    }
    assert.equal((await get("rates", `${cashier}|`))[2].split("!").length, 3);
    // Registrar Envío with numbers, and repeated with the codes or with one of each: the same send. Other data, OPD.
    const idOperacion = randomUUID();
    const sent = await post("send", sendBody(cashier, { idOperacion, idMonedaOrigen: "2", idMonedaDestino: "1" }));
    assert.equal(sent[0], "OK", sent.join("|"));
    assert.equal((await post("send", sendBody(cashier, { idOperacion })))[2], sent[2]);
    assert.equal((await get("send", `p=${sendBody(cashier, { idOperacion, idMonedaOrigen: "2" })}|3.0`))[2], sent[2]);
    er(await post("send", sendBody(cashier, { idOperacion, idMonedaOrigen: "2", Nota: "otra" })), "OPD", fields(sent[2])[1]);
    // The send comes back with the numbers: 12 is the currency the sender pays in, 16 the one the recipient receives.
    const row = fields((await get("recs", cashier))[3]);
    assert.deepEqual([row[1], row[11], row[15]], [fields(sent[2])[1], "2", "1"]);
    // Datos del Cliente: the currency of the client as a number; without one, 1.
    assert.equal(fields((await get("client", `${cashier}|cli-5`))[2])[7], "3");
    assert.equal(fields((await get("client", `${cashier}|cli-2`))[2])[7], "1");
  } finally { await app.close(); }
  // TNE of Tasas Vigentes: the currency as it came, as the Dato of an error with an idCliente.
  const plain = await open();
  try {
    const cashier = await plain.login(DEMO_CASHIER_EMAIL);
    er(await plain.get("rates", `${cashier}|3`), "TNE", "3");
    er(await plain.get("rates", `${cashier}|EUR`), "TNE", "EUR");
  } finally { await plain.app.close(); }
});

test("0.12: an idMoneda of -1 in Tasas Vigentes is all the currencies, and only there", async () => {
  const state = fixture(), now = new Date();
  setDailyRate(state, admin, { currency: "EUR", rate: "64.10", date: businessDate(now) }, now);
  const { app, post, get, login } = await open(state);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL);
    const all = (await get("rates", cashier))[2];
    assert.equal(all.split("!").length, 3);
    // -1 is the same as nothing: by GET with and without p= and the version, and by POST with and without it.
    for (const parameters of [`${cashier}|-1`, `p=${cashier}|-1`, `p=${cashier}|-1|3.0`, `${cashier}|-1|3.0`]) assert.equal((await get("rates", parameters))[2], all, parameters);
    for (const body of [`${cashier}|-1`, `${cashier}|-1|3.0`]) assert.equal((await post("rates", body))[2], all, body);
    // Only -1 exactly: other negative numbers, -01 and -1 with a space are no currency.
    for (const value of ["-01", "-2", "%20-1", "1-"]) er(await get("rates", `${cashier}|${value}`), "PIN", "idMoneda");
    // Cotizar and Registrar Envío need a currency: -1 is still PIN there.
    er(await get("quote", `${cashier}|-1|1|100.00`), "PIN", "idMonedaOrigen");
    er(await post("send", sendBody(cashier, { idMonedaDestino: "-1" })), "PIN", "idMonedaDestino");
  } finally { await app.close(); }
  // Without a rate of the euro, -1 is the currencies that have one, never TNE: the peso always comes.
  const plain = await open();
  try {
    const cashier = await plain.login(DEMO_CASHIER_EMAIL);
    assert.deepEqual((await plain.get("rates", `${cashier}|-1`))[2].split("!").map((row) => fields(row)[0]), ["1", "2"]);
  } finally { await plain.app.close(); }
});

test("0.13: a card in Registrar Envío with its surcharge, the surcharge in Cotizar, and Porcentajes", async () => {
  const state = fixture(), now = new Date();
  // 3.5 % of surcharge for a credit card: on the 105.00 of the example, 3.675 rounds to 3.68.
  setCommissionPolicy(state, admin, { transactionCommissionBps: 500, managerCommissionBps: 0, deliveryCommissionBps: 200, creditCardCommissionBps: 350 }, now);
  const { app, store, post, get, login } = await open(state);
  const credit = (token: string, change: Partial<Send> = {}, card = "1|Ana Pérez|4242") =>
    `${sendBody(token, { idForma_Pago: "2", Recibido: "", Referencia: "AUT-123", Verificado: "1", TotalAPagar: "108.68", ...change })}|${card}`;
  const debit = (token: string, card: string, change: Partial<Send> = {}) =>
    `${sendBody(token, { idForma_Pago: "2", Recibido: "", Referencia: "AUT-9", Verificado: "1", ...change })}|${card}`;
  let after: State, creditOperation = "", creditAnswer = "";
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL);
    // Porcentajes: the three of the configuration, as Cotizar uses them.
    assert.deepEqual(fields((await get("fees", cashier))[2]), ["5.00", "2.00", "3.50"]);
    assert.deepEqual(fields((await get("fees", `p=${cashier}|3.0`))[2]), ["5.00", "2.00", "3.50"]);
    er(await get("fees", `${cashier}|x`), "PIN", "Parametros");
    er(await get("fees", await login("supervisora@cyp.local")), "SPE");
    er(await get("fees", "esto-no-es-una-sesion"), "SNE");
    // Cotizar: the percentage, the surcharge and the total of a credit card at the end; the 8 data of before stay.
    const quoted = fields((await get("quote", `${cashier}|2|1|100.00`))[2]);
    assert.deepEqual(quoted, ["100.00", "5.00", "105.00", "5806.50", "5.00", "118.50", "59.250000", "1.000000", "3.50", "3.68", "108.68"]);
    // Credit: TotalAPagar is the TotalConTarjeta of Cotizar. The answer keeps its 10 data, with the total paid.
    creditOperation = randomUUID();
    const sent = await post("send", credit(cashier, { idOperacion: creditOperation }));
    assert.equal(sent[0], "OK", sent.join("|"));
    creditAnswer = sent[2];
    const envio = fields(sent[2]);
    assert.equal(envio.length, 10);
    assert.deepEqual(envio.slice(5), ["100.00", "5.00", "108.68", "5806.50", "0.00"]);
    // Repeated, by POST or with the version, the same send.
    assert.equal((await post("send", credit(cashier, { idOperacion: creditOperation })))[2], sent[2]);
    assert.equal((await get("send", `p=${credit(cashier, { idOperacion: creditOperation }).replace("Ana Pérez", "Ana%20P%C3%A9rez")}|3.0`))[2], sent[2]);
    const saved = (await store.read()).remittances.transfers.find((transfer) => transfer.envioReference === envio[1])!;
    assert.deepEqual([saved.totalAmount, saved.payment?.method, saved.payment?.cardType, saved.payment?.cardSurchargeAmount, saved.payment?.cardholderName, saved.payment?.last4],
      [10_500, "card", "credit", 368, "Ana Pérez", "4242"]);
    // Listado de Recibos: the form of payment 2 and the same total paid; no answer gives the holder or the 4 digits back.
    const listed = await get("recs", cashier);
    const row = listed[3].split("!").map(fields).find((item) => item[1] === envio[1])!;
    assert.deepEqual([row[14], row[17]], ["108.68", "2"]);
    assert.ok(!listed.join("|").includes("4242") && !listed.join("|").includes("Ana P"));
    // The total without the surcharge is not what the person pays: CCA.
    er(await post("send", credit(cashier, { TotalAPagar: "105.00" })), "CCA");
    // Debit: no surcharge; the holder and the 4 digits, both or neither.
    const plainDebit = await post("send", debit(cashier, "2||"));
    assert.equal(plainDebit[0], "OK", plainDebit.join("|")); assert.equal(fields(plainDebit[2])[7], "105.00");
    assert.equal((await post("send", debit(cashier, "2|Ana Pérez|4242")))[0], "OK");
    er(await post("send", debit(cashier, "2|Ana Pérez|")), "PIN", "Ultimos4");
    er(await post("send", debit(cashier, "2||4242")), "PIN", "Titular");
    // The data of a card, each with its name. Never the full number: only the last 4 digits.
    er(await post("send", credit(cashier, {}, "|Ana Pérez|4242")), "PIN", "idTipoTarjeta");
    er(await post("send", credit(cashier, {}, "3|Ana Pérez|4242")), "PIN", "idTipoTarjeta");
    er(await post("send", credit(cashier, {}, "1||4242")), "PIN", "Titular");
    er(await post("send", credit(cashier, {}, "1|12345|4242")), "PIN", "Titular");
    er(await post("send", credit(cashier, {}, `1|Ana${String.fromCharCode(0x200b)} Pérez|4242`)), "PIN", "Titular");
    er(await post("send", credit(cashier, {}, "1|Ana Pérez|")), "PIN", "Ultimos4");
    er(await post("send", credit(cashier, {}, "1|Ana Pérez|424")), "PIN", "Ultimos4");
    er(await post("send", credit(cashier, {}, "1|Ana Pérez|4242424242424242")), "PIN", "Ultimos4");
    er(await post("send", credit(cashier, { Recibido: "120.00" })), "PIN", "Recibido");
    er(await post("send", credit(cashier, { Referencia: "" })), "PIN", "Referencia");
    er(await post("send", credit(cashier, { Verificado: "0" })), "PNV");
    // A card needs the box open too, though no cash comes in.
    er(await post("send", credit(await login("signos@cyp.local", SIGNS))), "CNA");
    // 16 data or 19: 17 or 18 is PIN. With the other forms of payment the three of the card go empty.
    er(await post("send", `${sendBody(cashier)}|1`), "PIN", "Parametros");
    er(await post("send", `${sendBody(cashier)}|1|Ana`), "PIN", "Parametros");
    er(await post("send", `${sendBody(cashier)}|1||`), "PIN", "idTipoTarjeta");
    er(await post("send", `${sendBody(cashier)}||Ana Pérez|`), "PIN", "Titular");
    // Cash with the three empty is the same petition as with 16 data: the same send when it is repeated.
    const cashOperation = randomUUID();
    const cash = await post("send", sendBody(cashier, { idOperacion: cashOperation }));
    assert.equal(cash[0], "OK");
    assert.equal((await post("send", `${sendBody(cashier, { idOperacion: cashOperation })}|||`))[2], cash[2]);
    after = await store.read();
  } finally { await app.close(); }
  // A central that keeps the card encrypted: a credit, or a debit with the 4 digits, is registered from the central (ORC);
  // a debit without them is not affected, and a send already registered is still answered.
  const vaulted = await open(after, false, true, true);
  try {
    const cashier = await vaulted.login(DEMO_CASHIER_EMAIL);
    assert.equal((await vaulted.post("send", credit(cashier, { idOperacion: creditOperation })))[2], creditAnswer);
    const refused = await vaulted.post("send", credit(cashier));
    er(refused, "ORC"); assert.match(refused[3], /desde la central/);
    er(await vaulted.post("send", debit(cashier, "2|Ana Pérez|4242")), "ORC");
    assert.equal((await vaulted.post("send", debit(cashier, "2||")))[0], "OK");
  } finally { await vaulted.app.close(); }
});

test("0.14: Iniciar Sesión ends with the percentages of Porcentajes, empty exactly when Porcentajes answers SPE", async () => {
  const state = fixture(), now = new Date();
  setCommissionPolicy(state, admin, { transactionCommissionBps: 500, managerCommissionBps: 0, deliveryCommissionBps: 200, creditCardCommissionBps: 350 }, now);
  const { app, post, get } = await open(state);
  // Whoever quotes gets them; the supervisor (who sees them in the web but cannot quote) and a client do not.
  const expected: Record<string, string> = { "admin@cyp.local": "5.00;2.00;3.50", [DEMO_CASHIER_EMAIL]: "5.00;2.00;3.50",
    "collector@cyp.local": "5.00;2.00;3.50", "supervisora@cyp.local": ";;", "cliente@cyp.local": ";;" };
  try {
    for (const [email, percentages] of Object.entries(expected)) {
      const ok = await post("login", `${email}|${DEMO_PASSWORD}`);
      assert.equal(ok.length, 6, email); assert.equal(ok[0], "OK", email);
      assert.equal(ok[5], percentages, email);
      const fees = await get("fees", ok[2]);
      if (ok[5] === ";;") er(fees, "SPE"); else assert.deepEqual(fees.slice(2), [ok[5]], email);
      assert.equal((await get("logout", ok[2]))[0], "OK");
    }
  } finally { await app.close(); }
  // With no percentages saved they are 0.00, which is not the same as empty.
  const bare = fixture(); delete bare.remittances.commissionPolicy;
  const plain = await open(bare);
  try {
    const ok = await plain.post("login", `${DEMO_CASHIER_EMAIL}|${DEMO_PASSWORD}`);
    assert.equal(ok[5], "0.00;0.00;0.00");
    assert.equal((await plain.get("fees", ok[2]))[2], ok[5]);
  } finally { await plain.app.close(); }
});

// Caja de Remesas (0.15). The boxes of other days are made in the state before the server starts, with the functions
// that take the date: a petition always works with the day of today.
const dayText = (date: Date) => businessDate(date).replace(/-/g, "");
function cashFixture() {
  const state = fixture(), now = new Date(), yesterday = new Date(now.getTime() - 86_400_000);
  state.accounts.push(account("caja-2", "caja2@cyp.local", "cashier"));
  // The Cajero de práctica: dollars open today (fixture); pesos closed yesterday with 1500.00 counted and 500.00
  // discharged, so 1000.00 pass to the next opening; euros left open yesterday with 200.00.
  const pesos = openRemittanceCash(state, admin, { operatorId: "demo-cashier", currency: "DOP", openingAmount: 150_000 }, operators, yesterday);
  closeRemittanceCash(state, admin, pesos.id, 150_000, yesterday, 50_000);
  openRemittanceCash(state, admin, { operatorId: "demo-cashier", currency: "EUR", openingAmount: 20_000 }, operators, yesterday);
  // caja-2: pesos closed yesterday with nothing in them. For a Cajero that opening is fixed too, at 0.00.
  const empty = openRemittanceCash(state, admin, { operatorId: "caja-2", currency: "DOP", openingAmount: 0 }, operators, yesterday);
  closeRemittanceCash(state, admin, empty.id, 0, yesterday);
  return { state, today: dayText(now), yesterday: dayText(yesterday) };
}
const cashRows = (parts: string[]) => { assert.equal(parts[0], "OK", parts.join("|")); return parts[2].split("!"); };
const customCashier = (id: string, remittancePermissions: string[]) => ({ ...account(id, `${id}@cyp.local`, "cashier"), permissionMode: "custom" as const,
  permissionIds: [1], permissionRevision: 1, remittancePermissions: remittancePermissions as never });

test("0.15: Estado de la Caja, the four states of a box, each datum with one meaning, and the opening that is fixed", async () => {
  const { state, today, yesterday } = cashFixture();
  // An account that may change an opening of zero (a permission out of the ones of a Cajero, so with exceptions of
  // role): for it, a close of 0.00 does not fix the next opening.
  state.accounts.push({ ...customCashier("abre-libre", ["remittances.view", "remittances.cash.view", "remittances.cash.open", "remittances.cash.opening.edit"]), roleExceptions: true });
  const before = new Date(Date.now() - 86_400_000);
  const free = openRemittanceCash(state, admin, { operatorId: "abre-libre", currency: "DOP", openingAmount: 0 }, operators, before);
  closeRemittanceCash(state, admin, free.id, 0, before);
  const { app, post, get, login } = await open(state);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), second = await login("caja2@cyp.local");
    // One record per currency, in the order of the Listado de Monedas:
    // idMoneda;idEstadoCaja;Fecha;MontoApertura;Saldo;MontoContado;MontoDescargo;MontoAperturaFijo;PuedeAbrir;PuedeCerrar.
    // The Fecha is the day of the box of the record; with no box, today: the day of the one that would be opened.
    const answer = await get("cash", cashier);
    assert.equal(answer.length, 3);
    assert.deepEqual(cashRows(answer), [`1;0;${today};;;;;1000.00;1;1`, `2;1;${today};0.00;0.00;;;;1;1`, `3;3;${yesterday};200.00;200.00;;;;1;1`]);
    assert.deepEqual(cashRows(await post("cash", cashier)), cashRows(answer), "by POST, the same");
    assert.deepEqual(cashRows(await get("cash", `p=${cashier}|3.0`)), cashRows(answer), "as the application calls");
    // A close of 0.00 fixes the opening of a Cajero at 0.00 (not empty); with no box before, any amount is taken.
    assert.deepEqual(cashRows(await get("cash", second)), [`1;0;${today};;;;;0.00;1;1`, `2;0;${today};;;;;;1;1`, `3;0;${today};;;;;;1;1`]);
    assert.equal(cashRows(await get("cash", await login("abre-libre@cyp.local")))[0], `1;0;${today};;;;;;1;0`, "with the permission to change an opening of zero it is free");
    // Whoever may not open or close is told so in each record: a Cobrador closes his box but does not open it.
    assert.deepEqual(cashRows(await get("cash", await login("collector@cyp.local"))), [`1;0;${today};;;;;;0;1`, `2;1;${today};0.00;0.00;;;;0;1`, `3;0;${today};;;;;;0;1`]);
    assert.deepEqual(cashRows(await get("cash", await login("supervisora@cyp.local"))), [`1;0;${today};;;;;;0;0`, `2;0;${today};;;;;;0;0`, `3;0;${today};;;;;;0;0`]);
    er(await get("cash", await login("cliente@cyp.local")), "SPE");
    er(await get("cash", `${cashier}|de más`), "PIN", "Parametros");
    er(await get("cash", "esto-no-es-una-sesion"), "SNE");
  } finally { await app.close(); }
});

test("0.15: Abrir Caja opens the box of today once, with the amount the central fixes, and says how a box stands when it cannot", async () => {
  const { state, today, yesterday } = cashFixture();
  const { app, store, post, get, login } = await open(state);
  const openBody = (token: string, amount: string, currency: string, idOperacion: string = randomUUID(), date = today) => `${token}|${idOperacion}|${amount}|${currency}|${date}`;
  const openings = async () => (await store.read()).remittances.events.filter((event) => event.type === "opened").length;
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), second = await login("caja2@cyp.local"), start = await openings();
    // The amount is the one the central fixes: what was left at the close of the box before. The Dato says which.
    const refused = randomUUID();
    const fixed = await post("cashopen", openBody(second, "5.00", "1", refused));
    er(fixed, "MNC", "0.00"); assert.match(fixed[3], /0\.00/);
    er(await post("cashopen", openBody(cashier, "1500.00", "1")), "MNC", "1000.00");
    // A box that is not «sin abrir»: ECI, and the Dato is how it stands (1 open today, 3 open from a day before).
    er(await post("cashopen", openBody(cashier, "0.00", "2")), "ECI", "1");
    er(await post("cashopen", openBody(cashier, "200.00", "3")), "ECI", "3");
    // Only the box of today is opened: a petition kept from another day opens nothing.
    er(await post("cashopen", openBody(second, "0.00", "1", randomUUID(), yesterday)), "ECI", "0");
    assert.equal(await openings(), start, "a petition that is refused opens nothing");
    // The opening: the record of that currency as it is left.
    const idOperacion = randomUUID();
    const opened = await post("cashopen", openBody(cashier, "1000.00", "1", idOperacion));
    assert.equal(opened.length, 3); assert.deepEqual(cashRows(opened), [`1;1;${today};1000.00;1000.00;;;;1;1`]);
    const after = await store.read(), box = after.remittances.cashSessions.find((cash) => cash.operatorId === "demo-cashier" && cash.currency === "DOP" && cash.status === "open")!;
    assert.deepEqual([box.openedBy, box.openingAmount, Boolean(box.carriedFrom)], ["demo-cashier", 100_000, true]);
    assert.ok(after.adminTools!.traces.some((trace) => trace.resource === "/cyp_cashopen" && trace.resourceId === box.id));
    // The same petition again, because its answer was lost: the same answer and no other box, by POST or as the application calls.
    assert.deepEqual((await post("cashopen", openBody(cashier, "1000.00", "1", idOperacion))).slice(2), opened.slice(2));
    assert.deepEqual((await get("cashopen", `p=${openBody(cashier, "1000.00", "1", idOperacion)}|3.0`)).slice(2), opened.slice(2));
    assert.deepEqual((await post("cashopen", openBody(cashier, "1000.00", "DOP", idOperacion))).slice(2), opened.slice(2), "the currency by its code is the same petition");
    assert.equal(await openings(), start + 1);
    // The same idOperacion with other data is not a repetition; another idOperacion finds the box already open.
    er(await post("cashopen", openBody(cashier, "999.00", "1", idOperacion)), "OPD");
    er(await post("cashopen", openBody(cashier, "1000.00", "1")), "ECI", "1");
    // An idOperacion is used up only by an OK: the one of the attempt that was refused serves for the opening.
    assert.deepEqual(cashRows(await post("cashopen", openBody(second, "0.00", "1", refused))), [`1;1;${today};0.00;0.00;;;;1;1`]);
    // With no box before, any amount: and with the box open the send is registered and its money is in the Saldo.
    er(await post("send", sendBody(second)), "CNA");
    const dollars = randomUUID();
    assert.deepEqual(cashRows(await post("cashopen", openBody(second, "250.00", "USD", dollars))), [`2;1;${today};250.00;250.00;;;;1;1`]);
    // The idOperacion of an operation of the box is of the box: a send with the same one is another operation.
    assert.equal((await post("send", sendBody(second, { idOperacion: dollars })))[0], "OK");
    assert.equal(cashRows(await get("cash", second))[1], `2;1;${today};250.00;355.00;;;;1;1`);
    // A Cobrador does not open his box: it is opened for him in the central.
    er(await post("cashopen", openBody(await login("collector@cyp.local"), "0.00", "1")), "SPE");
    // What is written wrong. Always 5 data; an amount left out and the version after it never make an opening.
    er(await post("cashopen", `${second}|${randomUUID()}|0.00|3`), "PIN", "Parametros");
    er(await post("cashopen", `${openBody(second, "0.00", "3")}|de más`), "PIN", "Parametros");
    er(await post("cashopen", openBody(second, "0.00", "3", "con espacio")), "PIN", "idOperacion");
    er(await post("cashopen", openBody(second, "5", "3")), "PIN", "MontoApertura");
    er(await post("cashopen", openBody(second, "", "3")), "PIN", "MontoApertura");
    er(await post("cashopen", openBody(second, "0.00", "9")), "PIN", "idMoneda");
    er(await post("cashopen", openBody(second, "0.00", "3", randomUUID(), "")), "PIN", "Fecha");
    er(await post("cashopen", openBody(second, "0.00", "3", randomUUID(), "2026-12-01")), "PIN", "Fecha");
    er(await get("cashopen", `p=${second}|${randomUUID()}|3|${today}|3.10`), "PIN", "MontoApertura");
    assert.equal(cashRows(await get("cash", second))[2], `3;0;${today};;;;;;1;1`, "none of them opened the box of euros");
  } finally { await app.close(); }
});

test("0.15: Cerrar Caja closes the box it names by its Fecha and no other, with the exact count, and a discharge lowers the next opening", async () => {
  const { state, today, yesterday } = cashFixture();
  state.accounts.push(customCashier("sin-cierre", ["remittances.view", "remittances.create", "remittances.cash.view", "remittances.cash.open"]));
  openRemittanceCash(state, admin, { operatorId: "sin-cierre", currency: "USD", openingAmount: 0 }, operators, new Date());
  const { app, store, post, get, login } = await open(state);
  const closeBody = (token: string, counted: string, discharged: string, currency: string, date: string, idOperacion: string = randomUUID()) =>
    `${token}|${idOperacion}|${counted}|${discharged}|${currency}|${date}`;
  const openBody = (token: string, amount: string, currency: string) => `${token}|${randomUUID()}|${amount}|${currency}|${today}`;
  const closings = async () => (await store.read()).remittances.events.filter((event) => event.type === "closed").length;
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), start = await closings();
    // The box of euros was left open yesterday. A petition closes only the box of the Fecha it names: with the Fecha of
    // today, where there is no box, it is told how that currency stands.
    er(await post("cashclose", closeBody(cashier, "200.00", "0.00", "3", today)), "ECI", "3");
    // The count has to be the Saldo, to the cent; the Dato says it. A discharge cannot be more than what was counted.
    er(await post("cashclose", closeBody(cashier, "199.99", "0.00", "3", yesterday)), "MNC", "200.00");
    er(await post("cashclose", closeBody(cashier, "199.00", "500.00", "3", yesterday)), "MNC", "200.00");
    er(await post("cashclose", closeBody(cashier, "200.00", "300.00", "3", yesterday)), "PIN", "MontoDescargo");
    assert.equal(await closings(), start, "a petition that is refused closes nothing");
    // The close of a box of a day before leaves that currency «sin abrir», with the opening that follows fixed:
    // what was counted less what was discharged.
    const idOperacion = randomUUID();
    const closed = await post("cashclose", closeBody(cashier, "200.00", "50.00", "3", yesterday, idOperacion));
    assert.equal(closed.length, 3); assert.deepEqual(cashRows(closed), [`3;0;${today};;;;;150.00;1;1`]);
    const euros = (await store.read()).remittances.cashSessions.find((cash) => cash.operatorId === "demo-cashier" && cash.currency === "EUR")!;
    assert.deepEqual([euros.status, euros.closedBy, euros.countedAmount], ["closed", "demo-cashier", 20_000]);
    assert.ok((await store.read()).adminTools!.traces.some((trace) => trace.resource === "/cyp_cashclose" && trace.resourceId === euros.id));
    // The same petition again answers how the currency stands; another idOperacion finds that box already closed.
    assert.deepEqual((await get("cashclose", `p=${closeBody(cashier, "200.00", "50.00", "3", yesterday, idOperacion)}|3.0`)).slice(2), closed.slice(2));
    er(await post("cashclose", closeBody(cashier, "200.00", "50.00", "3", yesterday)), "ECI", "0");
    assert.equal(await closings(), start + 1);
    // The box of today opens with what was left, and the petition of yesterday's close, repeated late, does not close it:
    // it answers how the currency stands now.
    assert.deepEqual(cashRows(await post("cashopen", openBody(cashier, "150.00", "3"))), [`3;1;${today};150.00;150.00;;;;1;1`]);
    assert.deepEqual(cashRows(await post("cashclose", closeBody(cashier, "200.00", "50.00", "3", yesterday, idOperacion))), [`3;1;${today};150.00;150.00;;;;1;1`]);
    er(await post("cashclose", closeBody(cashier, "150.00", "0.00", "3", yesterday)), "ECI", "1");
    assert.equal(await closings(), start + 1, "the box of today stays open");
    // The box of today: closed, it brings what was counted and discharged, and that day nothing else is done with it.
    assert.deepEqual(cashRows(await post("cashclose", closeBody(cashier, "0.00", "0.00", "2", today))), [`2;2;${today};0.00;;0.00;0.00;;1;1`]);
    er(await post("send", sendBody(cashier)), "CNA");
    er(await post("cashopen", openBody(cashier, "0.00", "2")), "ECI", "2");
    er(await post("cashadd", `${cashier}|${randomUUID()}|10.00||2|${today}`), "ECI", "2");
    er(await post("cashclose", closeBody(cashier, "0.00", "0.00", "2", today)), "ECI", "2");
    // A Cobrador closes the box that was opened for him; who lacks the permission does not, nor does supervision.
    assert.deepEqual(cashRows(await post("cashclose", closeBody(await login("collector@cyp.local"), "0.00", "0.00", "USD", today))), [`2;2;${today};0.00;;0.00;0.00;;0;1`]);
    er(await post("cashclose", closeBody(await login("sin-cierre@cyp.local"), "0.00", "0.00", "2", today)), "SPE");
    er(await post("cashclose", closeBody(await login("supervisora@cyp.local"), "0.00", "0.00", "2", today)), "SPE");
    // What is written wrong. Always 6 data; a discharge left out and the version after it never make a discharge.
    er(await post("cashclose", `${cashier}|${randomUUID()}|150.00|0.00|3`), "PIN", "Parametros");
    er(await post("cashclose", `${closeBody(cashier, "150.00", "0.00", "3", today)}|de más`), "PIN", "Parametros");
    er(await post("cashclose", closeBody(cashier, "150.00", "0.00", "3", today, "con espacio")), "PIN", "idOperacion");
    er(await post("cashclose", closeBody(cashier, "150", "0.00", "3", today)), "PIN", "MontoContado");
    er(await post("cashclose", closeBody(cashier, "150.00", "", "3", today)), "PIN", "MontoDescargo");
    er(await post("cashclose", closeBody(cashier, "150.00", "0.00", "9", today)), "PIN", "idMoneda");
    er(await post("cashclose", closeBody(cashier, "150.00", "0.00", "3", "")), "PIN", "Fecha");
    er(await post("cashclose", closeBody(cashier, "150.00", "0.00", "3", "2026-12-01")), "PIN", "Fecha");
    er(await get("cashclose", `p=${cashier}|${randomUUID()}|150.00|3|${today}|3.10`), "PIN", "MontoDescargo");
    assert.equal(cashRows(await get("cash", cashier))[2], `3;1;${today};150.00;150.00;;;;1;1`, "none of them closed the box of euros");
  } finally { await app.close(); }
});

test("0.15: Entrega a Caja gives cash to the open box of today once, and with it a box that opened at zero can deliver", async () => {
  const { state, today, yesterday } = cashFixture();
  const { app, store, post, get, login } = await open(state);
  const addBody = (token: string, amount: string, currency: string, note = "", idOperacion: string = randomUUID(), date = today) => `${token}|${idOperacion}|${amount}|${note}|${currency}|${date}`;
  const additions = async () => ((await store.read()).remittances.cashMovements ?? []).filter((movement) => movement.type === "addition");
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), second = await login("caja2@cyp.local");
    // Only to the box that is open today: ECI with how the box stands (0 sin abrir, 3 open from a day before), also for
    // the box of euros named by its own Fecha, and for a petition kept from another day.
    er(await post("cashadd", addBody(cashier, "100.00", "1")), "ECI", "0");
    er(await post("cashadd", addBody(cashier, "100.00", "3")), "ECI", "3");
    er(await post("cashadd", addBody(cashier, "100.00", "3", "", randomUUID(), yesterday)), "ECI", "3");
    er(await post("cashadd", addBody(cashier, "100.00", "2", "", randomUUID(), yesterday)), "ECI", "1");
    er(await post("cashadd", addBody(cashier, "0.00", "2")), "MIN");
    assert.equal((await additions()).length, 0);
    // The delivery: the Saldo goes up, and the note stays with the movement.
    const idOperacion = randomUUID();
    const added = await post("cashadd", addBody(cashier, "100.00", "2", "Fondo de la mañana", idOperacion));
    assert.equal(added.length, 3); assert.deepEqual(cashRows(added), [`2;1;${today};0.00;100.00;;;;1;1`]);
    const [movement] = await additions();
    assert.deepEqual([movement.amount, movement.note, movement.actorId, movement.currency], [10_000, "Fondo de la mañana", "demo-cashier", "USD"]);
    assert.ok((await store.read()).adminTools!.traces.some((trace) => trace.resource === "/cyp_cashadd" && trace.resourceId === movement.cashSessionId));
    // The same petition again adds nothing; the same idOperacion with another amount is not a repetition.
    assert.deepEqual((await post("cashadd", addBody(cashier, "100.00", "2", "Fondo de la mañana", idOperacion))).slice(2), added.slice(2));
    assert.deepEqual((await get("cashadd", `p=${encodeURIComponent(addBody(cashier, "100.00", "USD", "Fondo de la mañana", idOperacion))}|3.0`)).slice(2), added.slice(2));
    er(await post("cashadd", addBody(cashier, "200.00", "2", "Fondo de la mañana", idOperacion)), "OPD");
    assert.equal((await additions()).length, 1);
    // A box whose opening is fixed at zero has no money to deliver a send until cash is given to it.
    const send = fields((await post("send", sendBody(cashier)))[2]);
    assert.equal(cashRows(await post("cashopen", `${second}|${randomUUID()}|0.00|1|${today}`))[0], `1;1;${today};0.00;0.00;;;;1;1`);
    const payBody = `${second}|${randomUUID()}|${send[1]}|5806.50`;
    er(await post("pay", payBody), "CSF", "1");
    assert.deepEqual(cashRows(await post("cashadd", addBody(second, "6000.00", "1"))), [`1;1;${today};0.00;6000.00;;;;1;1`]);
    assert.equal((await post("pay", payBody))[0], "OK");
    assert.equal(cashRows(await get("cash", second))[0], `1;1;${today};0.00;193.50;;;;1;1`);
    // A Cobrador gives no cash to his box (it asks for the permission of opening it), nor does supervision.
    er(await post("cashadd", addBody(await login("collector@cyp.local"), "10.00", "2")), "SPE");
    er(await post("cashadd", addBody(await login("supervisora@cyp.local"), "10.00", "2")), "SPE");
    // What is written wrong. Always 6 data, the Nota empty or with up to 500 characters; the version after a datum left
    // out never lands on the amount.
    er(await post("cashadd", `${cashier}|${randomUUID()}|10.00||2`), "PIN", "Parametros");
    er(await post("cashadd", `${addBody(cashier, "10.00", "2", "nota")}|de más`), "PIN", "Parametros");
    er(await post("cashadd", addBody(cashier, "10.00", "2", "", "con espacio")), "PIN", "idOperacion");
    er(await post("cashadd", addBody(cashier, "10", "2")), "PIN", "Monto");
    er(await post("cashadd", addBody(cashier, "10.00", "9")), "PIN", "idMoneda");
    er(await post("cashadd", addBody(cashier, "10.00", "2", "x".repeat(501))), "PIN", "Nota");
    er(await post("cashadd", addBody(cashier, "10.00", "2", "", randomUUID(), "hoy")), "PIN", "Fecha");
    er(await get("cashadd", `p=${cashier}|${randomUUID()}|10.00||2|3.10`), "PIN", "Fecha");
    er(await get("cashadd", `p=${cashier}|${randomUUID()}||2|${today}|3.10`), "PIN", "Monto");
    assert.equal((await additions()).length, 2);
  } finally { await app.close(); }
});

// Datos del Recibo and Envíos Entregados (0.16).
const COMPANY = { "general.empresa": "Remesas Ejemplo SRL", "general.eslogan": "Rápido y seguro", "general.direccion": "Av. Principal 10, Local 2",
  "general.telefono": "809-555-0100", "general.rnc": "1-01-00000-1", receiptFooterNote: "Nota: Guarde su recibo" };
const receiptGroups = (parts: string[]) => { assert.equal(parts[0], "OK", parts.join("|")); assert.equal(parts.length, 5); return parts.slice(2).map(fields); };

test("0.16: Datos del Recibo brings the send, the company of its receipt and what the printed receipts add, for whoever sees that send", async () => {
  const state = fixture();
  state.systemConfig = { ...state.systemConfig, ...COMPANY };
  state.accounts.push(account("caja-2", "caja2@cyp.local", "cashier"), account("caja-3", "caja3@cyp.local", "cashier"),
    customCashier("solo-ver", ["remittances.view"]), customCashier("solo-entregar", ["remittances.receipts"]));
  const { app, store, post, get, login } = await open(state);
  const card = (token: string, tail: string) => `${sendBody(token, { idForma_Pago: "2", Recibido: "", Referencia: "AUT-7788", Banco: "Banco Popular", Verificado: "1" })}|${tail}`;
  // The same data as the web prints them: the receipt of the central, made with its own function.
  const web = async (numEnvio: string) => {
    const now = await store.read(), transfer = now.remittances.transfers.find((row) => row.envioReference === numEnvio)!;
    const names = new Map(now.accounts.map((row) => [row.id, row.name]));
    const receipt = remittanceReceipt(transfer as never, remittanceReceiptIssuer(now), "—", names.get(transfer.registeredBy) ?? "—", true, "sender");
    const rows = new Map(receipt.sections.flatMap((section) => section.rows.map(([label, value]) => [String(label), String(value)] as const)));
    return { issuer: [receipt.issuer.name, receipt.issuer.slogan ?? "", receipt.issuer.address, receipt.issuer.phone, receipt.issuer.rnc ?? "", cleanReceiptFooterNote(receipt.footer)], rows };
  };
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), second = await login("caja2@cyp.local");
    const sent = fields((await post("send", sendBody(cashier, { idRemitente: "cli-1", idDestinatario: "cli-2" })))[2]);
    // Three groups: the record of the send, the company and the detail.
    const answer = await get("receipt", `${cashier}|${sent[1]}`);
    const [envio, empresa, detalle] = receiptGroups(answer);
    assert.equal(answer[2], (await get("recs", cashier))[3], "the record of Listado de Recibos");
    assert.equal(envio.length, 20);
    assert.deepEqual(empresa, ["Remesas Ejemplo SRL", "Rápido y seguro", "Av. Principal 10, Local 2", "809-555-0100", "1-01-00000-1", "Guarde su recibo"]);
    const saved = (await store.read()).remittances.transfers.find((row) => row.envioReference === sent[1])!;
    assert.deepEqual(detalle, [saved.senderContact!.code, "Calle 5 #12, Santiago", "118.50", "", "Cajero de práctica", "", "", ""]);
    const printed = await web(sent[1]);
    assert.deepEqual(empresa, printed.issuer, "the company the web prints");
    assert.deepEqual([detalle[0], detalle[1], detalle[4]], [printed.rows.get("Código del Cliente"), printed.rows.get("Dirección"), printed.rows.get("Registrado por")]);
    assert.ok(printed.rows.has("Cargo de entrega"));
    assert.deepEqual((await post("receipt", `${cashier}|${sent[1]}`)).slice(2), answer.slice(2), "by POST, the same");
    assert.deepEqual((await get("receipt", `p=${cashier}|${sent[1]}|3.0`)).slice(2), answer.slice(2), "as the application calls");
    // The company is the one saved in the send: a change of today does not rewrite a receipt already given.
    await store.transaction((draft) => { draft.systemConfig = { ...draft.systemConfig, "general.empresa": "Otro Nombre SRL", receiptFooterNote: "Otra nota" }; });
    assert.deepEqual(receiptGroups(await get("receipt", `${cashier}|${sent[1]}`))[1], empresa);
    // Saved without its data (a send of before the company was written): those of today, with the foot note that was saved.
    await store.transaction((draft) => {
      draft.remittances.transfers.find((row) => row.envioReference === sent[1])!.receiptIssuer = { name: "Cobros y Pagos", address: "", phone: "", email: "", footerNote: "Nota: la de aquel día" };
    });
    const today = receiptGroups(await get("receipt", `${cashier}|${sent[1]}`))[1];
    assert.deepEqual(today, ["Otro Nombre SRL", "Rápido y seguro", "Av. Principal 10, Local 2", "809-555-0100", "1-01-00000-1", "la de aquel día"]);
    assert.deepEqual(today, (await web(sent[1])).issuer);
    // Neither with its data: the name of the application goes out empty, never «Cobros y Pagos».
    await store.transaction((draft) => { draft.systemConfig = { ...draft.systemConfig, "general.empresa": "Cobros y Pagos", "general.eslogan": "", "general.direccion": "", "general.telefono": "", "general.rnc": "", receiptFooterNote: "" }; });
    const none = receiptGroups(await get("receipt", `${cashier}|${sent[1]}`))[1];
    assert.deepEqual(none, ["", "", "", "", "", "la de aquel día"]); assert.deepEqual(none, (await web(sent[1])).issuer);
    // With no company saved at all (an old row), the one of today and the foot note of always.
    await store.transaction((draft) => { delete draft.remittances.transfers.find((row) => row.envioReference === sent[1])!.receiptIssuer; });
    const old = receiptGroups(await get("receipt", `${cashier}|${sent[1]}`))[1];
    assert.equal(old[5], "Conserve este recibo. Para consultas o reclamaciones, presente la referencia del envío."); assert.deepEqual(old, (await web(sent[1])).issuer);
    // A card: its type, and nothing of the payment that the paper does not print.
    const credit = fields((await post("send", card(cashier, "1|Ana Pérez|4242")))[2]), debit = fields((await post("send", card(cashier, "2||")))[2]);
    const creditAnswer = await get("receipt", `${cashier}|${credit[1]}`);
    assert.equal(receiptGroups(creditAnswer)[2][3], "1"); assert.equal(receiptGroups(await get("receipt", `${cashier}|${debit[1]}`))[2][3], "2");
    for (const hidden of ["AUT-7788", "Banco Popular", "Ana Pérez", "4242"]) assert.ok(!creditAnswer.join("|").includes(hidden), hidden);
    // Who sees it: who registered it; anyone who delivers, while it is pending; who delivered it. Another Cajero, once
    // it is delivered, is told it does not exist for him.
    assert.equal((await get("receipt", `${second}|${sent[1]}`))[0], "OK", "pending: whoever may deliver sees it");
    assert.equal((await get("receipt", `${await login("solo-entregar@cyp.local")}|${sent[1]}`))[0], "OK", "with the permission of Entregas only");
    er(await get("receipt", `${await login("solo-ver@cyp.local")}|${sent[1]}`), "ENE", sent[1]);
    await store.transaction((draft) => {
      const row = draft.remittances.transfers.find((transfer) => transfer.envioReference === sent[1])!;
      row.status = "paid"; row.paidAt = new Date().toISOString(); row.paidBy = "caja-2";
    });
    assert.equal(receiptGroups(await get("receipt", `${second}|${sent[1]}`))[0][5], "1", "who delivered it");
    assert.equal((await get("receipt", `${cashier}|${sent[1]}`))[0], "OK", "who registered it");
    er(await get("receipt", `${await login("caja3@cyp.local")}|${sent[1]}`), "ENE", sent[1]);
    assert.equal((await get("receipt", `${await login("supervisora@cyp.local")}|${sent[1]}`))[0], "OK", "supervision reads every send");
    er(await get("receipt", `${await login("cliente@cyp.local")}|${sent[1]}`), "SPE");
    // A cancelled send brings its date, its reason and the reference of the refund; a name that is not there, empty.
    await store.transaction((draft) => {
      const row = draft.remittances.transfers.find((transfer) => transfer.envioReference === credit[1])!;
      row.status = "cancelled"; row.cancelledAt = new Date().toISOString(); row.cancelledBy = "demo-cashier"; row.cancelReason = "El cliente desistió";
      row.refund = { method: "card", reference: "DEV-5501", confirmedBy: "demo-cashier", confirmedAt: row.cancelledAt }; row.registeredBy = "cuenta-borrada";
    });
    const [cancelled, , cancelDetail] = receiptGroups(await get("receipt", `${cashier}|${credit[1]}`));
    assert.equal(cancelled[5], "2"); assert.match(cancelDetail[5], /^\d{14}$/); assert.deepEqual(cancelDetail.slice(6), ["El cliente desistió", "DEV-5501"]); assert.equal(cancelDetail[4], "");
    er(await get("receipt", `${second}|${credit[1]}`), "ENE", credit[1]);
    // «Registrado por» is the name of the account that registered it, also of one of the system, and when it is not
    // the one of the operator of the send.
    const boss = await login("admin@cyp.local"), own = fields((await post("send", sendBody(boss)))[2]);
    assert.equal(receiptGroups(await get("receipt", `${boss}|${own[1]}`))[2][4], "Administración");
    await store.transaction((draft) => { draft.remittances.transfers.find((transfer) => transfer.envioReference === debit[1])!.registeredBy = "demo-admin"; });
    assert.equal(receiptGroups(await get("receipt", `${cashier}|${debit[1]}`))[2][4], "Administración");
    // A Cobrador sees the send whose sender is of his route.
    assert.equal((await get("receipt", `${await login("collector@cyp.local")}|${sent[1]}`))[0], "OK");
    // A row of before, with no contacts, no payment and no calculation, and a card saved without its type: empty
    // data and 0.00, never a failure. A separator or a line break in a text comes as a space; a note that is only
    // «Nota:» comes empty. The company is still the one the web prints.
    await store.transaction((draft) => {
      const row = draft.remittances.transfers.find((transfer) => transfer.envioReference === own[1])!;
      delete row.senderContact; delete row.recipientContact; delete row.payment; delete row.calculation;
      row.receiptIssuer = { name: " Remesas; Ejemplo ", address: "Calle 1|Local 2\nSantiago", phone: " 809-555-0100 ", email: "", footerNote: "Nota:" };
      delete (draft.remittances.transfers.find((transfer) => transfer.envioReference === debit[1])!.payment as { cardType?: string }).cardType;
    });
    const [, oldCompany, oldDetail] = receiptGroups(await get("receipt", `${boss}|${own[1]}`));
    assert.deepEqual(oldDetail, ["", "", "0.00", "", "Administración", "", "", ""]);
    assert.deepEqual(oldCompany, ["Remesas  Ejemplo", "", "Calle 1 Local 2 Santiago", "809-555-0100", "", ""]);
    assert.equal(receiptGroups(await get("receipt", `${cashier}|${debit[1]}`))[2][3], "", "a card with no type saved");
    // What is written wrong, and a send that is not there.
    er(await get("receipt", cashier), "PIN", "NumEnvio");
    er(await get("receipt", `${cashier}|env00000001`), "PIN", "NumEnvio");
    er(await get("receipt", `${cashier}|${sent[1]}|de más`), "PIN", "Parametros");
    er(await get("receipt", `${cashier}|ENV00000099`), "ENE", "ENV00000099");
  } finally { await app.close(); }
});

test("0.16: Envíos Entregados lists the delivered sends an account sees in Entregas, by the day of the delivery, the latest first", async () => {
  const state = fixture(), now = new Date();
  state.accounts.push(account("caja-2", "caja2@cyp.local", "cashier"), customCashier("solo-ver", ["remittances.view"]), customCashier("solo-entregar", ["remittances.receipts"]));
  for (const operatorId of ["demo-cashier", "caja-2"]) openRemittanceCash(state, admin, { operatorId, currency: "DOP", openingAmount: 2_000_000 }, operators, now);
  const { app, store, post, get, login } = await open(state);
  const numbers = (parts: string[]) => { assert.equal(parts[0], "OK", parts.join("|")); return parts[3].split("!").map((row) => fields(row)[1]); };
  const yesterday = new Date(now.getTime() - 86_400_000), today = dayText(now), dayBefore = dayText(yesterday);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), second = await login("caja2@cyp.local"), supervisor = await login("supervisora@cyp.local");
    er(await get("paid", second), "RNE");
    const [one, two, three] = [fields((await post("send", sendBody(cashier)))[2]), fields((await post("send", sendBody(cashier)))[2]), fields((await post("send", sendBody(cashier)))[2])];
    assert.equal((await post("pay", `${second}|${randomUUID()}|${one[1]}|5806.50`))[0], "OK");
    assert.equal((await post("pay", `${cashier}|${randomUUID()}|${two[1]}|5806.50`))[0], "OK");
    // A Cajero, the ones he delivered; supervision and Administración, all of them: the latest delivery first.
    const mine = await get("paid", second);
    assert.equal(mine.length, 4); assert.equal(mine[2], "0"); assert.deepEqual(numbers(mine), [one[1]]);
    const row = fields(mine[3]);
    assert.equal(row.length, 20); assert.equal(row[5], "1"); assert.match(row[18], /^\d{14}$/);
    assert.deepEqual(numbers(await get("paid", cashier)), [two[1]]);
    assert.deepEqual(numbers(await get("paid", supervisor)), [two[1], one[1]]);
    assert.deepEqual(numbers(await get("paid", await login("admin@cyp.local"))), [two[1], one[1]]);
    assert.deepEqual(numbers(await get("paid", `p=${second}|3.0`)), [one[1]], "as the application calls");
    assert.deepEqual(numbers(await post("paid", `${second}|${today}|${today}|1`)), [one[1]]);
    er(await get("paid", `${second}|||2`), "RNE");
    // The day is the one of the delivery, not the one of the send: sent three days ago and delivered yesterday.
    await store.transaction((draft) => {
      const transfer = draft.remittances.transfers.find((item) => item.envioReference === one[1])!;
      transfer.createdAt = new Date(now.getTime() - 3 * 86_400_000).toISOString(); transfer.paidAt = yesterday.toISOString();
    });
    er(await get("paid", second), "RNE");
    assert.deepEqual(numbers(await get("paid", `${second}|${dayBefore}`)), [one[1]]);
    assert.deepEqual(numbers(await get("paid", `${supervisor}|${dayBefore}|${today}`)), [two[1], one[1]]);
    // A row marked as delivered without its date is left out: it never fails the list.
    await store.transaction((draft) => {
      const transfer = draft.remittances.transfers.find((item) => item.envioReference === three[1])!;
      transfer.status = "paid"; transfer.paidBy = "caja-2"; delete transfer.paidAt;
    });
    er(await get("paid", second), "RNE");
    // The dates, as in Listado de Recibos.
    er(await get("paid", `${second}|2026-12-01`), "PIN", "FechaInicial");
    er(await get("paid", `${second}|${today}|${dayBefore}`), "PIN", "FechaFinal");
    er(await get("paid", `${second}|20260101|20260201`), "PIN", "FechaFinal");
    er(await get("paid", `${second}|||0`), "PIN", "Pagina");
    er(await get("paid", `${second}||||de más`), "PIN", "Parametros");
    // With the permission of Entregas only it is asked (he delivered none); a Cobrador, the ones to recipients of his
    // route (none here). Who does not see deliveries does not ask for them.
    er(await get("paid", await login("solo-entregar@cyp.local")), "RNE");
    er(await get("paid", await login("collector@cyp.local")), "RNE");
    er(await get("paid", await login("solo-ver@cyp.local")), "SPE");
    er(await get("paid", await login("cliente@cyp.local")), "SPE");
  } finally { await app.close(); }
});

// Cancelar Envío (0.17).
test("0.17: Cancelar Envío cancels a pending send once, gives back what its sender paid, and only who registered it or Administración may", async () => {
  const state = fixture(), now = new Date();
  // 3.5 % of surcharge for a credit card: the sender of the example pays 108.68 with it.
  setCommissionPolicy(state, admin, { transactionCommissionBps: 500, managerCommissionBps: 0, deliveryCommissionBps: 200, creditCardCommissionBps: 350 }, now);
  state.accounts.push(account("caja-2", "caja2@cyp.local", "cashier"));
  openRemittanceCash(state, admin, { operatorId: "caja-2", currency: "USD", openingAmount: 0 }, operators, now);
  const { app, store, post, get, login } = await open(state);
  const cancelBody = (token: string, numEnvio: string, total = "105.00", change: { reason?: string; reference?: string; verified?: string; idOperacion?: string } = {}) =>
    [token, change.idOperacion ?? randomUUID(), numEnvio, total, change.reason ?? "El cliente desistió", change.reference ?? "", change.verified ?? ""].join("|");
  const cancellations = async () => (await store.read()).remittances.events.filter((event) => event.type === "cancelled").length;
  const dollars = async (operatorId: string) => {
    const current = await store.read();
    return cashBalance(current, current.remittances.cashSessions.find((cash) => cash.operatorId === operatorId && cash.currency === "USD")!).expected;
  };
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), second = await login("caja2@cyp.local"), boss = await login("admin@cyp.local");
    const sendOperation = randomUUID();
    const one = fields((await post("send", sendBody(cashier, { idOperacion: sendOperation })))[2]);
    assert.equal(await dollars("demo-cashier"), 10_500);
    // What is written wrong. Always seven data, and a reason; a datum left out and the version after it never make a total.
    er(await post("cancel", cancelBody(cashier, one[1], "105.00", { idOperacion: "con espacio" })), "PIN", "idOperacion");
    er(await post("cancel", cancelBody(cashier, "env00000001")), "PIN", "NumEnvio");
    er(await post("cancel", cancelBody(cashier, one[1], "105")), "PIN", "TotalAPagar");
    er(await post("cancel", cancelBody(cashier, one[1], "105.00", { reason: "" })), "PIN", "Motivo");
    er(await post("cancel", cancelBody(cashier, one[1], "105.00", { reason: "x".repeat(501) })), "PIN", "Motivo");
    er(await post("cancel", cancelBody(cashier, one[1], "105.00", { verified: "2" })), "PIN", "DevolucionVerificada");
    er(await post("cancel", `${cashier}|${randomUUID()}|${one[1]}|105.00|motivo|`), "PIN", "Parametros");
    er(await post("cancel", `${cancelBody(cashier, one[1])}|de más`), "PIN", "Parametros");
    er(await get("cancel", `p=${encodeURIComponent(`${cashier}|${randomUUID()}|${one[1]}|motivo||`)}|3.10`), "PIN", "TotalAPagar");
    // A send that is not there; a send of another user, who is not told its amount; an amount that is not the one of the send.
    er(await post("cancel", cancelBody(cashier, "ENV00000099")), "ENE", "ENV00000099");
    er(await post("cancel", cancelBody(second, one[1])), "EDO", one[1]);
    er(await post("cancel", cancelBody(second, one[1], "1.00")), "EDO", one[1]);
    const refused = randomUUID();
    er(await post("cancel", cancelBody(cashier, one[1], "104.99", { idOperacion: refused })), "MNC", one[1]);
    // With cash no data of a refund come: the money leaves the box.
    er(await post("cancel", cancelBody(cashier, one[1], "105.00", { reference: "DEV-1" })), "PIN", "ReferenciaDevolucion");
    er(await post("cancel", cancelBody(cashier, one[1], "105.00", { verified: "1" })), "PIN", "DevolucionVerificada");
    assert.equal(await cancellations(), 0, "a petition that is refused cancels nothing");
    // The cancellation, with the idOperacion of the attempt that was refused (an idOperacion is used up only by an OK):
    // the record of the send, cancelled, and what the sender paid leaves the box of who registered it.
    const same = cancelBody(cashier, one[1], "105.00", { idOperacion: refused });
    const cancelled = await post("cancel", same);
    assert.equal(cancelled.length, 3); assert.equal(cancelled[0], "OK", cancelled.join("|"));
    const row = fields(cancelled[2]);
    assert.equal(row.length, 20); assert.deepEqual([row[0], row[1], row[5], row[14]], [one[0], one[1], "2", "105.00"]);
    const saved = (await store.read()).remittances.transfers.find((transfer) => transfer.envioReference === one[1])!;
    assert.deepEqual([saved.status, saved.cancelledBy, saved.cancelReason, saved.refund], ["cancelled", "demo-cashier", "El cliente desistió", undefined]);
    assert.equal(await dollars("demo-cashier"), 0);
    assert.ok((await store.read()).adminTools!.traces.some((trace) => trace.resource === "/cyp_cancel" && trace.resourceId === saved.id));
    // The same petition again, because its answer was lost: the same answer, and nothing is given back twice.
    assert.deepEqual((await post("cancel", same)).slice(2), cancelled.slice(2));
    assert.deepEqual((await get("cancel", `p=${encodeURIComponent(same)}|3.0`)).slice(2), cancelled.slice(2));
    assert.equal(await cancellations(), 1); assert.equal(await dollars("demo-cashier"), 0);
    // Another attempt is not a repetition; the same idOperacion with other data is OPD.
    er(await post("cancel", cancelBody(cashier, one[1])), "ENP", "2");
    const reused = await post("cancel", cancelBody(cashier, one[1], "105.00", { idOperacion: refused, reason: "otro motivo" }));
    er(reused, "OPD", one[1]); assert.match(reused[3], /no se canceló nada/);
    // The idOperacion of a cancellation and the one of a send are apart, both ways: a send is never told that it was
    // already registered because of a cancellation, and a cancellation is not refused because of a send.
    const crossed = fields((await post("send", sendBody(cashier, { idOperacion: refused })))[2]);
    assert.notEqual(crossed[1], one[1]);
    assert.equal(fields((await post("cancel", cancelBody(cashier, crossed[1], "105.00", { idOperacion: sendOperation })))[2])[1], crossed[1]);
    assert.equal((await post("send", sendBody(cashier, { idOperacion: sendOperation })))[2].split(";")[1], one[1], "the send of before, as it was registered");
    assert.equal(await dollars("demo-cashier"), 0);
    // Datos del Recibo brings the cancellation.
    const detail = fields((await get("receipt", `${cashier}|${one[1]}`))[4]);
    assert.match(detail[5], /^\d{14}$/); assert.deepEqual(detail.slice(6), ["El cliente desistió", ""]);
    // A transfer is given back by the bank: its reference and the word of the user that it is done. Nothing leaves the
    // box. With neither, PNV: it can be cancelled, and nothing has been given back yet.
    const transfer = fields((await post("send", sendBody(cashier, { idForma_Pago: "3", Recibido: "", Referencia: "TRX-1", Banco: "Banco Popular", Verificado: "1" })))[2]);
    er(await post("cancel", cancelBody(cashier, transfer[1])), "PNV");
    er(await post("cancel", cancelBody(cashier, transfer[1], "105.00", { verified: "1" })), "PIN", "ReferenciaDevolucion");
    const unverified = await post("cancel", cancelBody(cashier, transfer[1], "105.00", { reference: "DEV-77" }));
    er(unverified, "PNV"); assert.match(unverified[3], /devolución/);
    er(await post("cancel", cancelBody(cashier, transfer[1], "105.00", { reference: "DEV-77", verified: "0" })), "PNV");
    assert.equal((await post("cancel", cancelBody(cashier, transfer[1], "105.00", { reference: "DEV-77", verified: "1" })))[0], "OK");
    assert.equal((await store.read()).remittances.transfers.find((item) => item.envioReference === transfer[1])!.refund?.reference, "DEV-77");
    assert.equal(await dollars("demo-cashier"), 0);
    // A credit card: what the sender paid is the total with its surcharge.
    const credit = fields((await post("send", `${sendBody(cashier, { idForma_Pago: "2", Recibido: "", Referencia: "AUT-1", Verificado: "1", TotalAPagar: "108.68" })}|1|Ana Pérez|4242`))[2]);
    er(await post("cancel", cancelBody(cashier, credit[1], "105.00", { reference: "DEV-78", verified: "1" })), "MNC", credit[1]);
    assert.equal(fields((await post("cancel", cancelBody(cashier, credit[1], "108.68", { reference: "DEV-78", verified: "1" })))[2])[14], "108.68");
    // Administración cancels the send of another user, and the money leaves the box of who registered it. A send
    // already delivered is not cancelled.
    const two = fields((await post("send", sendBody(cashier)))[2]), three = fields((await post("send", sendBody(cashier)))[2]);
    assert.equal(await dollars("demo-cashier"), 21_000);
    assert.equal(fields((await post("cancel", cancelBody(boss, two[1])))[2])[5], "2");
    assert.equal(await dollars("demo-cashier"), 10_500);
    await store.transaction((draft) => {
      const paid = draft.remittances.transfers.find((item) => item.envioReference === three[1])!;
      paid.status = "paid"; paid.paidAt = new Date().toISOString(); paid.paidBy = "caja-2";
    });
    er(await post("cancel", cancelBody(cashier, three[1])), "ENP", "1");
    // The box of who registered the send: with no funds for the refund, CSF; closed, CNA, also when the payment was
    // not in cash and nothing would leave it. The Dato is the currency the sender paid in.
    const cash = fields((await post("send", sendBody(second)))[2]);
    const wired = fields((await post("send", sendBody(second, { idForma_Pago: "3", Recibido: "", Referencia: "TRX-2", Verificado: "1" })))[2]);
    await store.transaction((draft) => {
      const box = draft.remittances.cashSessions.find((item) => item.operatorId === "caja-2" && item.currency === "USD")!;
      withdrawRemittanceCash(draft, admin, box.id, { amount: 10_000, note: "Retiro de prueba" });
    });
    er(await post("cancel", cancelBody(second, cash[1])), "CSF", "2");
    await store.transaction((draft) => {
      const box = draft.remittances.cashSessions.find((item) => item.operatorId === "caja-2" && item.currency === "USD")!;
      closeRemittanceCash(draft, admin, box.id, cashBalance(draft, box).expected);
    });
    er(await post("cancel", cancelBody(second, cash[1])), "CNA", "2");
    er(await post("cancel", cancelBody(second, wired[1])), "CNA", "2");
    er(await post("cancel", cancelBody(second, wired[1], "105.00", { reference: "DEV-79", verified: "1" })), "CNA", "2");
    // Supervision does not cancel.
    er(await post("cancel", cancelBody(await login("supervisora@cyp.local"), three[1])), "SPE");
    assert.equal(await cancellations(), 5);
    // The repetition of a cancellation is answered with the box already closed.
    await store.transaction((draft) => {
      const box = draft.remittances.cashSessions.find((item) => item.operatorId === "demo-cashier" && item.currency === "USD")!;
      closeRemittanceCash(draft, admin, box.id, cashBalance(draft, box).expected);
    });
    assert.deepEqual((await post("cancel", same)).slice(2), cancelled.slice(2));
    assert.equal(await cancellations(), 5);
  } finally { await app.close(); }
});

test("0.17: Cancelar Envío is for the user a send is in the name of, one that is not seen is ENE, and at the same time there is one winner", async () => {
  const state = fixture(), now = new Date();
  state.accounts.push(account("caja-2", "caja2@cyp.local", "cashier"),
    customCashier("sin-cancelar", ["remittances.view", "remittances.create", "remittances.receipts"]));
  openRemittanceCash(state, admin, { operatorId: "demo-cashier", currency: "DOP", openingAmount: 2_000_000 }, operators, now);
  const { app, store, post, login } = await open(state);
  const cancelBody = (token: string, numEnvio: string, change: { reference?: string; verified?: string; idOperacion?: string } = {}) =>
    [token, change.idOperacion ?? randomUUID(), numEnvio, "105.00", "El cliente desistió", change.reference ?? "", change.verified ?? ""].join("|");
  const sentBy = async (token: string) => fields((await post("send", sendBody(token)))[2])[1];
  const saved = async (numEnvio: string) => (await store.read()).remittances.transfers.find((row) => row.envioReference === numEnvio)!;
  const change = (numEnvio: string, values: Record<string, unknown>) => store.transaction((draft) => { Object.assign(draft.remittances.transfers.find((row) => row.envioReference === numEnvio)!, values); });
  const box = async () => { const current = await store.read(); return cashBalance(current, current.remittances.cashSessions.find((cash) => cash.operatorId === "demo-cashier" && cash.currency === "USD")!).expected; };
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), second = await login("caja2@cyp.local"), boss = await login("admin@cyp.local");
    // Administración registered it in the name of the Cajero: it is his to cancel, whoever registered it.
    const named = await sentBy(cashier);
    await change(named, { registeredBy: "demo-admin" });
    assert.equal(fields((await post("cancel", cancelBody(cashier, named)))[2])[5], "2");
    // Of another user: pending, he sees it in Entregas (EDO); delivered or cancelled by others, it is not there for him.
    const other = await sentBy(cashier);
    er(await post("cancel", cancelBody(second, other)), "EDO", other);
    er(await post("cancel", cancelBody(second, named)), "ENE", named);
    await change(other, { status: "paid", paidAt: now.toISOString(), paidBy: "demo-cashier" });
    er(await post("cancel", cancelBody(second, other)), "ENE", other);
    er(await post("cancel", cancelBody(cashier, other)), "ENP", "1");
    er(await post("cancel", cancelBody(boss, other)), "ENP", "1");
    // An old send with no payment saved is given back in cash, as in the web.
    const old = await sentBy(cashier);
    await change(old, { payment: undefined });
    er(await post("cancel", cancelBody(cashier, old, { reference: "DEV-1", verified: "1" })), "PIN", "ReferenciaDevolucion");
    const before = await box();
    const record = fields((await post("cancel", cancelBody(cashier, old)))[2]);
    assert.deepEqual([record[5], record[17]], ["2", ""]);
    assert.equal(await box(), before - 10_500);
    // Two equal petitions at the same time: the same answer, given back once.
    const twice = await sentBy(cashier), start = await box(), petition = cancelBody(cashier, twice);
    const [a, b] = await Promise.all([post("cancel", petition), post("cancel", petition)]);
    assert.equal(a[0], "OK"); assert.deepEqual(b.slice(2), a.slice(2)); assert.equal(await box(), start - 10_500);
    // Two attempts with their own idOperacion: one OK and one ENP.
    const race = await sentBy(cashier);
    const answers = await Promise.all([post("cancel", cancelBody(cashier, race)), post("cancel", cancelBody(cashier, race))]);
    assert.deepEqual(answers.map((parts) => parts[0] === "OK" ? "OK" : `${parts[2]} ${parts[4]}`).sort(), ["ENP 2", "OK"]);
    // A cancellation and a delivery: one of them, never both; the idOperacion of one says nothing to the other.
    const both = await sentBy(cashier), shared = randomUUID();
    const [cancelled, paid] = await Promise.all([post("cancel", cancelBody(cashier, both, { idOperacion: shared })), post("pay", `${cashier}|${shared}|${both}|5806.50`)]);
    const winner = (await saved(both)).status;
    assert.equal([cancelled, paid].filter((parts) => parts[0] === "OK").length, 1);
    er(winner === "cancelled" ? paid : cancelled, "ENP", winner === "cancelled" ? "2" : "1");
    // Permissions: by name too. A Cobrador cancels his own.
    const mine = await sentBy(cashier);
    er(await post("cancel", cancelBody(await login("sin-cancelar@cyp.local"), mine)), "SPE");
    const collector = await login("collector@cyp.local");
    er(await post("cancel", cancelBody(collector, mine)), "EDO", mine);
    assert.equal(fields((await post("cancel", cancelBody(collector, await sentBy(collector))))[2])[5], "2");
  } finally { await app.close(); }
});

// Listado de Rutas and Nuevo Cliente (0.18).
test("0.18: Listado de Rutas gives the routes the web offers for a new client, by name, to whoever may register one", async () => {
  const state = fixture();
  state.accounts.push(customCashier("sin-clientes", ["remittances.view", "remittances.create"]));
  const { app, store, get, login } = await open(state);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), collector = await login("collector@cyp.local");
    const listed = async (token: string) => (await get("routes", token))[2].split("!").map(fields);
    const rows = await listed(cashier);
    assert.deepEqual(rows, [["route-2", "Gazcue · Centro"], ["route-3", "Los Prados"], ["route-1", "Zona Colonial"]]);
    const desk = (await store.read()).accounts.find((row) => row.email === DEMO_CASHIER_EMAIL)!;
    const web = remittanceSnapshot(await store.read(), { id: desk.id, name: desk.name, role: desk.role } as User, operators).clientRoutes;
    assert.deepEqual(rows.map(([id, name]) => ({ id, name })).sort((a, b) => a.id < b.id ? -1 : 1), [...web].sort((a, b) => a.id < b.id ? -1 : 1));
    assert.deepEqual(await listed(collector), [["route-1", "Zona Colonial"]], "a collector, his own");
    assert.deepEqual((await get("routes", `p=${cashier}|3.0`)).slice(2), (await get("routes", cashier)).slice(2));
    er(await get("routes", `${cashier}|1`), "PIN", "Parametros");
    er(await get("routes", await login("supervisora@cyp.local")), "SPE");
    er(await get("routes", await login("sin-clientes@cyp.local")), "SPE");
    await store.transaction((draft) => { for (const route of draft.routes) if (route.collectorId === "col-1") route.collectorId = "col-2"; });
    er(await get("routes", collector), "ORC");
  } finally { await app.close(); }
});

test("0.18: Nuevo Cliente saves a client once, with the rules of the web, and one that is already there is told by its idCliente", async () => {
  const state = fixture();
  state.accounts.push(customCashier("sin-clientes", ["remittances.view", "remittances.create"]));
  const { app, store, post, get, login } = await open(state);
  type New = { idOperacion: string; Nombre: string; Identificacion: string; Telefono: string; Direccion: string; idRuta: string; idMoneda: string };
  const body = (token: string, change: Partial<New> = {}) => {
    const v: New = { idOperacion: randomUUID(), Nombre: "Luisa Núñez", Identificacion: "402-7654321-0", Telefono: "809-555-0144", Direccion: "Calle 9 #3", idRuta: "route-2", idMoneda: "2", ...change };
    return [token, v.idOperacion, v.Nombre, v.Identificacion, v.Telefono, v.Direccion, v.idRuta, v.idMoneda].join("|");
  };
  const counts = async () => { const now = await store.read(); return [now.clients.length, now.clientIdentityReservations.length, now.idempotency.length]; };
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL);
    const start = await counts();
    // What is written wrong: the first datum of the petition that is wrong, and nothing is left behind.
    for (const [change, dato] of [
      [{ idOperacion: "con espacio" }, "idOperacion"], [{ idOperacion: "x".repeat(65) }, "idOperacion"],
      [{ Nombre: "" }, "Nombre"], [{ Nombre: "12345" }, "Nombre"], [{ Nombre: "x".repeat(161) }, "Nombre"],
      [{ Identificacion: "" }, "Identificacion"], [{ Identificacion: "---" }, "Identificacion"], [{ Identificacion: "001#234" }, "Identificacion"], [{ Identificacion: "1".repeat(81) }, "Identificacion"],
      [{ Identificacion: "INT00000031" }, "Identificacion"], [{ Identificacion: "cli-0000 0012" }, "Identificacion"],
      [{ Telefono: "809" }, "Telefono"], [{ Telefono: "809.555.0144" }, "Telefono"], [{ Direccion: "x".repeat(241) }, "Direccion"],
      [{ idRuta: "" }, "idRuta"], [{ idRuta: "route-99" }, "idRuta"], [{ idMoneda: "4" }, "idMoneda"], [{ idMoneda: "-1" }, "idMoneda"],
      [{ Identificacion: "", Telefono: "809" }, "Identificacion"], [{ Nombre: "Ana\nPérez" }, "Nombre"],
    ] as const) er(await post("newclient", body(cashier, change)), "PIN", dato);
    er(await post("newclient", body(cashier).split("|").slice(0, 7).join("|")), "PIN", "Parametros");
    er(await post("newclient", `${body(cashier)}|de más`), "PIN", "Parametros");
    er(await get("newclient", `p=${encodeURIComponent(body(cashier).split("|").slice(0, 7).join("|"))}|3.0`), "PIN", "idMoneda");
    const person = await post("newclient", body(cashier, { Nombre: "777" }));
    assert.match(person[3], /letras/, "the message is the one of the web");
    assert.deepEqual(await counts(), start, "a petition that is refused leaves no client, no code and no idOperacion");
    // The client: his number, the code of the series, and the eight data of Datos del Cliente.
    const operation = randomUUID(), petition = body(cashier, { idOperacion: operation });
    const created = await get("newclient", `p=${encodeURIComponent(petition)}|3.0`);
    assert.equal(created.length, 3, created.join("|")); assert.equal(created[0], "OK");
    const row = fields(created[2]);
    assert.match(row[0], /^[1-9]\d*$/); assert.match(row[1], /^CLI\d{8}$/);
    assert.deepEqual(row.slice(2), ["Luisa Núñez", "402-7654321-0", "809-555-0144", "", "Calle 9 #3", "2"]);
    const saved = (await store.read()).clients.find((client) => client.code === row[1])!;
    assert.deepEqual([saved.routeId, saved.active, saved.preferredCurrency, saved.internalIdentification], ["route-2", true, "USD", `INT${row[0].padStart(8, "0")}`]);
    assert.deepEqual((await get("client", `${cashier}|${row[0]}`))[2], created[2]);
    assert.deepEqual((await get("clients", `${cashier}|40276543210`))[3].split("!").map((line) => fields(line)[0]), [row[0]]);
    assert.ok((await store.read()).adminTools!.traces.some((trace) => trace.resource === "/cyp_newclient" && trace.resourceId === saved.id));
    const kept = (await store.read()).idempotency.find((item) => item.id.endsWith(`:client:${operation}`))!;
    assert.deepEqual(kept.response, { protocol: "cyp", clientId: saved.id }, "which client, and none of his data");
    // The same petition again, by POST, and with the currency by its code: the same client. With other data, OPD.
    assert.deepEqual((await post("newclient", petition)).slice(2), created.slice(2));
    assert.deepEqual((await post("newclient", body(cashier, { idOperacion: operation, idMoneda: "USD" }))).slice(2), created.slice(2));
    const reused = await post("newclient", body(cashier, { idOperacion: operation, Nombre: "Otra Persona" }));
    er(reused, "OPD", row[0]); assert.match(reused[3], /no se creó ninguno/);
    // The idOperacion of a client says nothing to a send, and the new client may be sent to at once.
    const sent = await post("send", sendBody(cashier, { idOperacion: operation, idDestinatario: row[0] }));
    assert.equal(sent[0], "OK", sent.join("|"));
    assert.equal((await counts())[0], start[0] + 1);
    // An empty currency is the peso: empty, 1 and DOP are the same petition. Phone and address may be empty.
    const plain = randomUUID(), bare = { idOperacion: plain, Identificacion: "PA-778899", Telefono: "", Direccion: "", idMoneda: "" };
    const second = fields((await post("newclient", body(cashier, bare)))[2]);
    assert.deepEqual(second.slice(3), ["PA-778899", "", "", "", "1"]);
    for (const idMoneda of ["1", "DOP"]) assert.equal(fields((await post("newclient", body(cashier, { ...bare, idMoneda })))[2])[0], second[0]);
    // A separator in a text is kept as the web keeps it, and goes out as a space; what is not seen becomes one.
    const marks = fields((await post("newclient", body(cashier, { Nombre: "Ana; Pérez! @sur", Direccion: "Calle 1; casa 2", Identificacion: "B\u200B99-1" })))[2]);
    assert.equal(marks.length, 8); assert.deepEqual([marks[2], marks[3], marks[6]], ["Ana  Pérez   sur", "B 99-1", "Calle 1  casa 2"]);
    // The same cédula however it is written: the client that is there, and no other is created.
    const before = await counts();
    for (const text of ["402-7654321-0", "40276543210", "402 7654321 0", "402.7654321.0", "402/7654321/0", "402\u200B76543210", "4\uFE0F0276543210"])
      er(await post("newclient", body(cashier, { Identificacion: text })), "CYE", row[0]);
    er(await post("newclient", body(cashier, { Identificacion: "pa778899" })), "CYE", second[0]);
    er(await post("newclient", body(cashier, { Identificacion: "001.1234567.8" })), "CYE", "cli-2");
    assert.deepEqual(await counts(), before);
    // With two records of one cédula the active one is the client, in either order; with only inactive ones, CIN.
    await store.transaction((draft) => {
      const copy = draft.clients.find((client) => client.id === "cli-2")!;
      draft.clients.unshift({ ...copy, id: "antes", code: "ANTES-1", active: false }); draft.clients.push({ ...copy, id: "despues", code: "DESPUES-1", active: false });
    });
    er(await post("newclient", body(cashier, { Identificacion: "00112345678" })), "CYE", "cli-2");
    await store.transaction((draft) => { draft.clients.find((client) => client.id === "cli-2")!.active = false; });
    const inactive = await post("newclient", body(cashier, { Identificacion: "00112345678" }));
    er(inactive, "CIN", "antes"); assert.match(inactive[3], /reactive/);
    // The repetition, with the client made inactive since: CIN, as Datos del Cliente. The petition still creates no other.
    await store.transaction((draft) => { draft.clients.find((client) => client.id === saved.id)!.active = false; });
    er(await post("newclient", petition), "CIN", row[0]);
    // A refused attempt leaves its idOperacion free.
    const retry = randomUUID();
    er(await post("newclient", body(cashier, { idOperacion: retry, Identificacion: "PA 778899" })), "CYE", second[0]);
    assert.equal((await post("newclient", body(cashier, { idOperacion: retry, Identificacion: "PA-778800" })))[0], "OK");
    // Permissions: Supervisión and a personalised account without the one of new clients, also to repeat.
    er(await post("newclient", body(await login("supervisora@cyp.local"), { Identificacion: "ZZ-1" })), "SPE");
    er(await post("newclient", body(await login("sin-clientes@cyp.local"), { Identificacion: "ZZ-1" })), "SPE");
  } finally { await app.close(); }
});

test("0.18: Nuevo Cliente at the same time and by a collector: one record per cédula, and only in his route", async () => {
  const { app, store, post, login, get } = await open();
  const body = (token: string, idOperacion: string, identification: string, route: string) => [token, idOperacion, "Cliente de Prueba", identification, "", "", route, ""].join("|");
  const clients = async () => (await store.read()).clients.length;
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), collector = await login("collector@cyp.local"), start = await clients();
    const [a, b] = await Promise.all([post("newclient", body(cashier, randomUUID(), "AA-100", "route-1")), post("newclient", body(cashier, randomUUID(), "AA100", "route-1"))]);
    assert.deepEqual([a, b].map((parts) => parts[0] === "OK" ? "OK" : parts[2]).sort(), ["CYE", "OK"]);
    const [done, refused] = a[0] === "OK" ? [a, b] : [b, a];
    assert.equal(refused[4], fields(done[2])[0]);
    const same = body(cashier, randomUUID(), "AA-200", "route-1");
    const [c, d] = await Promise.all([post("newclient", same), post("newclient", same)]);
    assert.equal(c[0], "OK"); assert.deepEqual(d.slice(2), c.slice(2));
    assert.equal(await clients(), start + 2);
    // A collector registers only in his route. A client of another one is told to him, and is no sender for him.
    er(await post("newclient", body(collector, randomUUID(), "AA-300", "route-2")), "PIN", "idRuta");
    assert.equal((await post("newclient", body(collector, randomUUID(), "AA-300", "route-1")))[0], "OK");
    const far = fields((await post("newclient", body(cashier, randomUUID(), "AA-400", "route-3")))[2])[0];
    er(await post("newclient", body(collector, randomUUID(), "AA-400", "route-1")), "CYE", far);
    er(await get("client", `${collector}|${far}|0`), "CFR", far);
    assert.equal((await get("client", `${collector}|${far}|1`))[0], "OK");
  } finally { await app.close(); }
});

// The idOperacion may be left out (0.19): the application asked the central not to take it into account.
test("0.19: Registrar Envío without an idOperacion (empty or shorter than 8) registers each time; from 8 on it is a key with its form", async () => {
  const { app, store, post, get, login } = await open();
  const sends = async () => (await store.read()).remittances.transfers.length;
  const keys = async () => (await store.read()).idempotency.length;
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), start = await sends(), rows = await keys();
    // Empty, the 999 the application sent, and seven characters: not taken into account, and no row is kept.
    const first = fields((await post("send", sendBody(cashier, { idOperacion: "" })))[2])[1];
    const again = fields((await post("send", sendBody(cashier, { idOperacion: "" })))[2])[1];
    assert.notEqual(first, again, "the same petition again is another send: nothing tells it apart");
    for (const short of ["999", "1234567", " 99 "]) assert.equal((await post("send", sendBody(cashier, { idOperacion: short })))[0], "OK", short);
    assert.equal(await sends(), start + 5); assert.equal(await keys(), rows);
    // As the application sends it, by GET with p= and the version: the place of the idOperacion stays, empty.
    const byGet = await get("send", `p=${encodeURIComponent(sendBody(cashier, { idOperacion: "" }))}|3.0`);
    assert.equal(byGet[0], "OK", byGet.join("|"));
    // Without the place (15 data) the data move one to the left, and a datum out of its place is PIN, never a send.
    const fifteen = sendBody(cashier).split("|").filter((_value, index) => index !== 1).join("|");
    er(await get("send", `p=${encodeURIComponent(fifteen)}|3.0`), "PIN", "idMonedaDestino");
    assert.equal(await sends(), start + 6);
    // From 8 characters on it is a key: the same petition answers the same send, other data OPD with its NumEnvio.
    const eight = sendBody(cashier, { idOperacion: "12345678" });
    const kept = fields((await post("send", eight))[2])[1];
    assert.equal(fields((await post("send", eight))[2])[1], kept);
    er(await post("send", sendBody(cashier, { idOperacion: "12345678", Nota: "otro envío" })), "OPD", kept);
    // A fixed value of 8 or more is a key too: a second send with it is not registered (what the contract warns of).
    const fixed = fields((await post("send", sendBody(cashier, { idOperacion: "00000000", idDestinatario: "cli-2" })))[2])[1];
    er(await post("send", sendBody(cashier, { idOperacion: "00000000", idDestinatario: "cli-3" })), "OPD", fixed);
    assert.equal((await post("send", sendBody(cashier, { idOperacion: "a".repeat(64) })))[0], "OK");
    assert.equal(await sends(), start + 9);
    // One meant as a key that does not have the form is never dropped without a word: PIN, and nothing is registered.
    for (const wrong of ["a".repeat(65), "abc_defgh", "añoañoaño", "con espacio"]) er(await post("send", sendBody(cashier, { idOperacion: wrong })), "PIN", "idOperacion");
    // A line break is PIN in any datum, before the rule of the idOperacion, short or long.
    for (const broken of ["99\n", "1234567\n8"]) er(await post("send", sendBody(cashier, { idOperacion: broken })), "PIN", "idOperacion");
    assert.equal(await sends(), start + 9);
  } finally { await app.close(); }
});

test("0.19: Entregar and Cancelar without an idOperacion: the same petition a moment later gets OK with the record and nothing moves twice; anything else ENP", async () => {
  const state = fixture(), now = new Date();
  state.accounts.push(account("caja-2", "caja2@cyp.local", "cashier"));
  for (const operatorId of ["demo-cashier", "caja-2"]) openRemittanceCash(state, admin, { operatorId, currency: "DOP", openingAmount: 2_000_000 }, operators, now);
  const { app, store, post, login } = await open(state);
  const events = async (type: string) => (await store.read()).remittances.events.filter((event) => event.type === type).length;
  const webToken = async (email: string) => (await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: DEMO_PASSWORD } })).json().token as string;
  const balance = async (operatorId: string, currency: string) => {
    const current = await store.read();
    return cashBalance(current, current.remittances.cashSessions.find((cash) => cash.operatorId === operatorId && cash.currency === currency)!).expected;
  };
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), second = await login("caja2@cyp.local"), boss = await login("admin@cyp.local");
    const rows = (await store.read()).idempotency.length;
    const one = fields((await post("send", sendBody(cashier, { idOperacion: "", idDestinatario: "cli-2" })))[2]);
    // Entregar Envío with the 999 of the application: delivered once; the same again (an answer that was lost) is OK
    // with the same record, and the box gives nothing more.
    const delivered = await post("pay", `${second}|999|${one[1]}|5806.50`);
    assert.equal(delivered[0], "OK", delivered.join("|"));
    assert.equal(fields(delivered[2])[5], "1", "delivered");
    const afterOne = await balance("caja-2", "DOP");
    const repeated = await post("pay", `${second}||${one[1]}|5806.50`);
    assert.deepEqual(fields(repeated[2]), fields(delivered[2]));
    assert.equal(await balance("caja-2", "DOP"), afterOne); assert.equal(await events("paid"), 1);
    // Another user without a key, or the same user with a new key: ENP, so the money is not given (it was another operation).
    er(await post("pay", `${cashier}||${one[1]}|5806.50`), "ENP", "1");
    er(await post("pay", `${second}|${randomUUID()}|${one[1]}|5806.50`), "ENP", "1");
    er(await post("pay", `${second}||${one[1]}|5806.00`), "MNC", one[1]);
    // Cancelar Envío without a key: once; the same user again gets the record; Administración, ENP with 2.
    const two = fields((await post("send", sendBody(cashier, { idOperacion: "" })))[2]);
    const dollars = await balance("demo-cashier", "USD");
    const cancelled = await post("cancel", [cashier, "", two[1], "105.00", "El cliente desistió", "", ""].join("|"));
    assert.equal(cancelled[0], "OK", cancelled.join("|"));
    assert.equal(fields(cancelled[2])[5], "2", "cancelled");
    const twice = await post("cancel", [cashier, "999", two[1], "105.00", "El cliente desistió", "", ""].join("|"));
    assert.deepEqual(fields(twice[2]), fields(cancelled[2]));
    er(await post("cancel", [cashier, "", two[1], "104.99", "El cliente desistió", "", ""].join("|")), "MNC", two[1]);
    assert.equal(await events("cancelled"), 1); assert.equal(await balance("demo-cashier", "USD"), dollars - 10_500, "given back once");
    er(await post("cancel", [boss, "", two[1], "105.00", "Otra vez", "", ""].join("|")), "ENP", "2");
    // A keyless delivery and a keyless cancellation keep a row each, by the send, with nothing of a person.
    assert.equal((await store.read()).idempotency.length, rows + 2);
    // A delivery made with a key, in the web or long before is not the petition again: ENP, and the money is not given.
    const three = fields((await post("send", sendBody(cashier, { idOperacion: "", idDestinatario: "cli-2" })))[2]);
    assert.equal((await post("pay", `${second}|${randomUUID()}|${three[1]}|5806.50`))[0], "OK");
    er(await post("pay", `${second}||${three[1]}|5806.50`), "ENP", "1");
    const four = fields((await post("send", sendBody(cashier, { idOperacion: "", idDestinatario: "cli-2" })))[2]);
    const web = await app.inject({ method: "POST", url: `/api/envios/${four[0]}/pagar`, payload: {}, headers: { authorization: `Bearer ${await webToken("caja2@cyp.local")}`, "idempotency-key": randomUUID() } });
    assert.equal(web.statusCode, 200, web.body);
    er(await post("pay", `${second}||${four[1]}|5806.50`), "ENP", "1");
    await store.transaction((current) => { for (const row of current.idempotency) if (row.id.includes(":sin-clave:")) row.createdAt = new Date(Date.now() - 16 * 60_000).toISOString(); });
    er(await post("pay", `${second}||${one[1]}|5806.50`), "ENP", "1");
    er(await post("cancel", [cashier, "", two[1], "105.00", "El cliente desistió", "", ""].join("|")), "ENP", "2");
  } finally { await app.close(); }
});

test("0.19: the box and a new client without an idOperacion: open and close again answer ECI, cash given again is given twice, a client again is CYE", async () => {
  const { state, today } = cashFixture();
  const { app, store, post, login } = await open(state);
  try {
    const cashier = await login(DEMO_CASHIER_EMAIL), rows = (await store.read()).idempotency.length;
    const pesos = (parts: string[]) => fields(cashRows(parts).find((row) => row.startsWith("1;"))!);
    // Pesos closed yesterday with 1000.00 passed to the opening of today.
    assert.equal(pesos(await post("cashopen", `${cashier}||1000.00|1|${today}`))[1], "1");
    er(await post("cashopen", `${cashier}|999|1000.00|1|${today}`), "ECI", "1");
    assert.equal(pesos(await post("cashadd", `${cashier}||10.00||1|${today}`))[4], "1010.00");
    assert.equal(pesos(await post("cashadd", `${cashier}||10.00||1|${today}`))[4], "1020.00", "the same cash again is given again");
    assert.equal(pesos(await post("cashclose", `${cashier}||1020.00|0.00|1|${today}`))[1], "2");
    er(await post("cashclose", `${cashier}||1020.00|0.00|1|${today}`), "ECI", "2");
    // Nuevo Cliente: the same petition again finds the client it created, by its identification.
    const body = [cashier, "", "Cliente Sin Clave", "AA-019", "", "", "route-1", ""].join("|");
    const made = await post("newclient", body);
    assert.equal(made[0], "OK", made.join("|"));
    er(await post("newclient", body), "CYE", fields(made[2])[0]);
    assert.equal((await store.read()).idempotency.length, rows, "no row without a key");
  } finally { await app.close(); }
});
