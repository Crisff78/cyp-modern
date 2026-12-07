// Plain-text protocol for the mobile application: the petitions of docs/protocolo-cyp/Protocolo CYP 0.19.txt.
// Each one is a thin adapter in front of the same functions the JSON API uses; no rule of the business lives here.
// Two things are its own: the idCliente (the number of the internal identification of the client instead of its id,
// clientIds and clientOf) and, in Entregar Envío, the order of its checks and the idOperacion that tells a repetition
// from another attempt (pay). Since 0.19 the idOperacion may be left out (operationOf).
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { businessDate, DomainError, type State, type User } from "./domain.js";
import type { Store } from "./store.js";
import { assertAuthSession, endOwnAuthSession, recordMutationTrace } from "./admin-tools.js";
import { authorizeRequest, currentAccessUser, guardCatalogChanges, requireRemittancePermission } from "./access.js";
import { SYSTEM_CLIENT_CODE } from "./client-identities.js";
import { remittanceClientDraft } from "./client-schema.js";
import { registerRemittanceClient } from "./remittance-client-registration.js";
import { listRemittanceClients, remittanceClientContact } from "./remittance-client-search.js";
import { pendingDeliveries } from "./remittance-delivery-search.js";
import {
  addRemittanceCash, cancelRemittance, canSeeOutgoing, canSeeReceipt, cashBalance, closeRemittanceCash, createRemittance, currencies, currentCash, DEFAULT_RECEIPT_FOOTER, deliverableByReference, getCommissionPolicy,
  openRemittanceCash, payoutOf, payRemittance, quoteRemittance, ratesInForce, remittanceCashStanding, remittanceClientRoutes, remittanceReceiptIssuer,
  type AmountMode, type CashStanding, type Currency, type Remittance,
} from "./remittances.js";
import { hasRemittancePermission } from "../../shared/access.mjs";
import {
  cardArchiveApplies, cardPaymentCharge, isCardholderNameDraft, isPaymentTextDraft, PaymentValidationError, totalPaidForTransfer,
  type CardType, type ReceiptIssuer, type RemittancePaymentInput,
} from "../../shared/remittances/payment.mjs";
import { boundedId } from "./input-validation.js";
import {
  assertOneLine, daysBetween, errorLine, hasLineBreak, invalid, isVersion, MAX_RECEIPT_DAYS, missing, moneyText, namedParameters, okLine, PAGE_SIZE,
  parseDate, parseMoney, parsePage, percentText, PROTOCOL_COMMANDS, PROTOCOL_PARAMETERS, protocolErrorOf, ProtocolError, protocolStamp, rawParameters, record, typedText,
  WHOLE_PETITION, withoutVersion, type ProtocolCommand,
} from "./text-protocol.js";
import { isShortSessionId, type sessionIdCodec } from "./text-protocol-session.js";

type Claims = User & { authVersion?: string; sid?: string; channel?: string };
/** Marks the session tokens given by this protocol: the JSON API does not take them (see the preHandler of app.ts). */
export const TEXT_PROTOCOL_CHANNEL = "cyp";
export type TextProtocolDeps = {
  store: Store;
  systemOperators: User[];
  /** A session token: of the web, or an idSesion given before version 0.5, marked with the channel of the protocol. */
  verifyToken: (token: string) => Claims;
  /** The idSesion of 32 characters and what it stands for (text-protocol-session.ts). */
  sessionIds: ReturnType<typeof sessionIdCodec>;
  claimsOfSession: (sid: string) => Promise<Claims | undefined>;
  /** The check of every request of the web (session alive, account, role, collector, permission of the path). */
  authenticate: (claims: Claims, method: string, path: string) => Promise<User>;
  /** `expiresAt`: when the record of the session ends. */
  signIn: (login: string, password: string, channel?: string) => Promise<{ token: string; user: User; expiresAt: string }>;
  loginBody: z.ZodType<{ email: string; password: string }>;
  /**
   * Whether the sign-in is taken by GET. A password in an address stays in the records of whatever is on the way, so
   * it is taken only where the data are fictitious (demo mode); elsewhere the sign-in stays POST-only until that is
   * decided (docs/PROTOCOLO-TEXTO-PLANO.md, «Antes de producción»).
   */
  passwordByGet: boolean;
  /**
   * Whether the central keeps the card encrypted (card-vault.ts). Then a payment that would need it (cardArchiveApplies)
   * is registered from the web, which takes the full number; this protocol never does.
   */
  cardArchiveRequired?: boolean;
};
export const TEXT_PROTOCOL_ROUTES = ["/cyp_login", "/cyp_:cmd"];
export const isTextProtocolRoute = (url: string | undefined) => url !== undefined && TEXT_PROTOCOL_ROUTES.includes(url);

// What the document calls PuedeEnviar and PuedeVerEnvios, as the paths of the JSON API that ask for the same.
const SEND: readonly [string, string] = ["POST", "/api/envios"], VIEW: readonly [string, string] = ["GET", "/api/envios"];
// Envíos por Entregar and Entregar Envío, and what the document calls PuedeEntregar, by the paths that ask for the same.
const PENDING: readonly [string, string] = ["GET", "/api/envios/recibos"], PAY: readonly [string, string] = ["POST", "/api/envios/x/pagar"];
// Caja de Remesas (0.15), by the paths of the web that do the same. Its state is read from the snapshot.
const CASH_VIEW: readonly [string, string] = ["GET", "/api/envios/snapshot"], CASH_OPEN: readonly [string, string] = ["POST", "/api/envios/cajas/abrir"];
const CASH_CLOSE: readonly [string, string] = ["POST", "/api/envios/cajas/x/cerrar"], CASH_ADD: readonly [string, string] = ["POST", "/api/envios/cajas/x/entregas"];
// Cancelar Envío (0.17), by the path of the web that cancels a send.
const CANCEL: readonly [string, string] = ["POST", "/api/envios/x/cancelar"];
/** The check of each petition that needs more than a session: the equivalent path and the permission by its own name. */
const ACCESS: Record<Exclude<ProtocolCommand, "login" | "logout" | "currencies" | "receipt">, readonly [readonly [string, string], Parameters<typeof requireRemittancePermission>[1]]> = {
  clients: [SEND, "remittances.create"], client: [SEND, "remittances.create"], quote: [SEND, "remittances.create"], send: [SEND, "remittances.create"],
  recs: [VIEW, "remittances.view"], pend: [PENDING, "remittances.receipts"], pay: [PAY, "remittances.pay"],
  // Tasas Vigentes, as Cotizar: whoever may quote sees the rates in force, as the web shows them to a cashier in the
  // snapshot of remittances. remittances.rates.view is for the window that registers and lists every rate.
  rates: [SEND, "remittances.create"],
  // Porcentajes, as Cotizar: the percentages a quote uses, and since 0.14 the sixth part of Iniciar Sesión. The web
  // gives them to whoever quotes, and also to a supervisor (commissions.view), who cannot quote: here, as in Cotizar,
  // only whoever quotes gets them.
  fees: [SEND, "remittances.create"],
  // The box of the user himself. Giving cash to an open box asks for the permission of opening it, as in the web.
  cash: [CASH_VIEW, "remittances.cash.view"], cashopen: [CASH_OPEN, "remittances.cash.open"],
  cashclose: [CASH_CLOSE, "remittances.cash.close"], cashadd: [CASH_ADD, "remittances.cash.open"],
  // Envíos Entregados (0.16), as Envíos por Entregar: what the account sees in Entregas de dinero.
  paid: [PENDING, "remittances.receipts"],
  cancel: [CANCEL, "remittances.cancel"],
  // A new client (0.18): in the web it is registered within a send, so it is for whoever may send and register clients.
  routes: [SEND, "remittances.clients.create"], newclient: [SEND, "remittances.clients.create"],
};
// Listado de Monedas is for whoever may send, see sends or deliver: the names of the currencies of a record.
const CURRENCY_ACCESS = [[SEND, "remittances.create"], [VIEW, "remittances.view"], [PENDING, "remittances.receipts"]] as const;
// Datos del Recibo is for whoever sees the send, in Envíos or in Entregas: either permission, each by its path.
const RECEIPT_ACCESS = [[VIEW, "remittances.view"], [PENDING, "remittances.receipts"]] as const;
const METHODS = { cash: "1", card: "2", transfer: "3", deposit: "4" } as const;
const STATUS = { pending: "0", paid: "1", cancelled: "2" } as const;
// idEstadoCaja: how the box of a user stands in one currency (remittanceCashStanding).
const CASH_STATES: Record<CashStanding, string> = { none: "0", open: "1", closedToday: "2", previousOpen: "3" };
// The names the central gives the currencies (collector-assignments.ts), for Listado de Monedas.
const CURRENCY_NAMES: Record<Currency, string> = { DOP: "Peso Dominicano", USD: "Dólar Americano", EUR: "Euro" };
// Since 0.11 the idMoneda of the protocol is a number, as in LSAN, where 1 is the peso; the code still comes in. Never
// renumbered once the application uses them: a repeated send would go in another currency.
const CURRENCY_IDS: Record<Currency, string> = { DOP: "1", USD: "2", EUR: "3" };
// A Map, not an object: a text such as «constructor» is no currency.
const CURRENCY_BY_ID: ReadonlyMap<string, Currency> = new Map(currencies.map((currency) => [CURRENCY_IDS[currency], currency]));
const AMOUNT_MODES: readonly AmountMode[] = ["source", "total", "destination"];
const CARD_TYPES: Record<string, CardType> = { "1": "credit", "2": "debit" };
const CARD_DATA = ["idTipoTarjeta", "Titular", "Ultimos4"] as const;
/** The surcharge of a card on a total, as the web computes it; an amount too large for it is PIN, never EIC. */
const cardChargeOf = (total: number, cardType: CardType | undefined, bps: number) => {
  try { return cardPaymentCharge(total, cardType, bps); }
  catch (error) {
    if (error instanceof PaymentValidationError) throw invalid("Monto", "El importe con el recargo de tarjeta no está dentro de lo que admite la central");
    throw error;
  }
};
/** Por_Comision;Por_CargoEntrega;Por_RecargoTarjeta: the answer of Porcentajes and, since 0.14, the end of Iniciar Sesión. */
function feesRecord(state: State) {
  const policy = getCommissionPolicy(state);
  return record(percentText(policy.transactionCommissionBps), percentText(policy.deliveryCommissionBps ?? 0), percentText(policy.creditCardCommissionBps ?? 0));
}
/**
 * The box of a user in one currency, as Estado de la Caja gives it:
 * idMoneda;idEstadoCaja;Fecha;MontoApertura;Saldo;MontoContado;MontoDescargo;MontoAperturaFijo;PuedeAbrir;PuedeCerrar.
 * Every datum means one thing and is empty when it does not apply to that state. The Fecha is the day of the box of
 * the record: with no box it is today, the day of the one that would be opened. The petitions that write send it back.
 */
function cashRecord(state: State, actor: User, currency: Currency, now: Date) {
  const { standing, cash, fixedOpening } = remittanceCashStanding(state, actor, currency, now);
  const balance = cash ? cashBalance(state, cash) : undefined, open = standing === "open" || standing === "previousOpen", closed = standing === "closedToday";
  const may = (permission: Parameters<typeof requireRemittancePermission>[1]) => hasRemittancePermission(actor, permission) ? "1" : "0";
  return record(CURRENCY_IDS[currency], CASH_STATES[standing], (cash ? cash.date : businessDate(now)).replace(/-/g, ""), cash ? moneyText(cash.openingAmount) : "",
    open && balance ? moneyText(balance.expected) : "", closed && cash ? moneyText(cash.countedAmount ?? 0) : "", closed && balance ? moneyText(balance.discharged) : "",
    fixedOpening === undefined ? "" : moneyText(fixedOpening), may("remittances.cash.open"), may("remittances.cash.close"));
}
/** The box is not as the petition needs it: the Dato is its idEstadoCaja of now, and the application asks for Estado de la Caja. */
const cashStateError = (state: State, actor: User, currency: Currency, now: Date) =>
  new ProtocolError("ECI", undefined, CASH_STATES[remittanceCashStanding(state, actor, currency, now).standing]);
const domainCode = (error: unknown) => error instanceof DomainError ? error.code : "";
const CLIENT_ERRORS: Record<string, string> = { CLIENT_NOT_FOUND: "CNE", CLIENT_INACTIVE: "CIN", FORBIDDEN: "CFR" };

const currencyOf = (name: string, value: string): Currency => {
  const currency = CURRENCY_BY_ID.get(value) ?? ((currencies as readonly string[]).includes(value) ? value as Currency : undefined);
  if (!currency) throw value === "" ? missing(name) : invalid(name);
  return currency;
};
const idOf = (name: string, value: string) => {
  if (value === "") throw missing(name);
  if (!boundedId.safeParse(value).success) throw invalid(name);
  return value;
};
/** The dates of a list by days: today when none comes, one day when only the first comes, MAX_RECEIPT_DAYS at most. */
const dateRangeOf = (input: Record<string, string>, now: Date) => {
  const from = input.FechaInicial === "" ? businessDate(now) : parseDate(input.FechaInicial);
  if (!from) throw invalid("FechaInicial");
  const to = input.FechaFinal === "" ? from : parseDate(input.FechaFinal);
  if (!to) throw invalid("FechaFinal");
  if (to < from) throw invalid("FechaFinal", "La FechaFinal es anterior a la FechaInicial");
  if (daysBetween(from, to) >= MAX_RECEIPT_DAYS) throw invalid("FechaFinal", `Entre la FechaInicial y la FechaFinal puede haber ${MAX_RECEIPT_DAYS} días como máximo`);
  return { from, to };
};
/**
 * The company of a printed receipt, Nombre;Eslogan;Direccion;Telefono;RNC;NotaPie, chosen as the web chooses it
 * (remittanceReceipt, in app/shared/remittances/receipt.ts, which the server cannot import; a test compares both):
 * the data saved in the send, and those of today only when the saved ones are not configured and those of today
 * are. The generic name of the application goes out empty. The foot note is the saved one first.
 */
function issuerRecord(state: State, transfer: Remittance) {
  const generic = (name?: string) => !name?.trim() || /^cobros y pagos$/i.test(name.trim());
  const unconfigured = (issuer: ReceiptIssuer) => generic(issuer.name) && ![issuer.slogan, issuer.address, issuer.phone, issuer.rnc].some((value) => value?.trim());
  const saved = transfer.receiptIssuer, today = remittanceReceiptIssuer(state);
  const issuer = saved && (!unconfigured(saved) || unconfigured(today)) ? saved : today;
  const footer = (saved?.footerNote || issuer.footerNote || DEFAULT_RECEIPT_FOOTER).trim().replace(/^nota:\s*/i, "");
  const text = (value?: string) => value?.trim() ?? "";
  return record(generic(issuer.name) ? "" : text(issuer.name), text(issuer.slogan), text(issuer.address), text(issuer.phone), text(issuer.rnc), footer);
}
/**
 * The idOperacion the application invents for a petition that writes, so that a repetition is not done twice. Since
 * 0.19 it may be left out (the application asked for it): empty or shorter than 8 characters, like the 999 it sent, it
 * is not taken into account and the petition goes without a row of that key. From 8 characters on it is a key, and
 * it has to have its form: one meant as a key is never dropped without a word.
 */
const operationOf = (value: string) => {
  if (value.length < 8) return undefined;
  if (!/^[A-Za-z0-9-]{8,64}$/.test(value)) throw invalid("idOperacion");
  return value;
};
/**
 * A delivery or a cancellation made without an idOperacion leaves a row of its own, by the send (`sin-clave` is never
 * an idOperacion row: those have nothing after the key). For a short while it tells the same petition again (an answer
 * that was lost) from anything else: a delivery made in the web, by another device or long before is still ENP, so
 * an OK never tells the application to give money that was already given.
 */
const KEYLESS_REPEAT_MS = 15 * 60_000;
const keylessScope = (actor: User, what: "pay" | "cancel", transferId: string) => `${TEXT_PROTOCOL_CHANNEL}:${actor.id}:sin-clave:${what}:${transferId}`;
const keylessRepeat = (state: State, actor: User, what: "pay" | "cancel", transferId: string, now: Date) => {
  const row = state.idempotency.find((item) => item.id === keylessScope(actor, what, transferId));
  return !!row && now.getTime() - Date.parse(row.createdAt) <= KEYLESS_REPEAT_MS;
};
/** An amount written as 1500.00, in cents. */
const amountOf = (name: string, value: string) => {
  if (value === "") throw missing(name);
  const cents = parseMoney(value);
  if (cents === undefined) throw invalid(name);
  return cents;
};
/** The Monto of a quote or of a send: zero has the format, but it is too small for anything. */
const sentAmountOf = (value: string) => {
  const cents = amountOf("Monto", value);
  if (cents === 0) throw new ProtocolError("MIN");
  return cents;
};
/** What a person typed: the characters that are not seen become spaces before the length is measured. */
const textOf = (name: string, value: string, max: number) => {
  const text = typedText(value);
  if (text.length > max) throw invalid(name, `El dato ${name} admite hasta ${max} caracteres`);
  return text;
};
const sideOf = (value: string) => {
  if (value !== "" && value !== "0" && value !== "1") throw invalid("Lado");
  return value === "1" ? "recipient" as const : "sender" as const;
};
const pageOf = (value: string) => {
  const page = parsePage(value);
  if (page === undefined) throw invalid("Pagina");
  return page;
};
/** One page of a list and whether more are left. */
const pageRows = <T>(rows: T[], page: number) => ({ rows: rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), more: rows.length > page * PAGE_SIZE ? "1" : "0" });
// The number as it goes out: 0, or up to 16 digits without zeros in front. 0031 is not one: it is looked for as an id.
const INTERNAL_IDENTIFICATION = /^INT[0-9]{8,16}$/, CLIENT_NUMBER = /^(0|[1-9][0-9]{0,15})$/;
/**
 * The Identificacion the protocol shows: the cédula or the passport. When a client is created without one, the web can
 * copy the client's own internal identification into it (Generar identificación); that copy is not a cédula and goes
 * out empty. Only the client's own: another text that looks like one may be a real document.
 */
const identityOf = (identification: string | undefined, internalIdentification: string | undefined) =>
  identification && identification !== internalIdentification ? identification : "";
/** The number of an internal identification, as text (16 digits do not fit in a Number): INT00000031 is 31. */
const numberOf = (internalIdentification?: string) =>
  internalIdentification && INTERNAL_IDENTIFICATION.test(internalIdentification) ? internalIdentification.slice(3).replace(/^0+(?=[0-9])/, "") : undefined;
/**
 * The idCliente of each client, by its id, built once per petition with every client (also the inactive ones and those
 * of other routes). Since 0.8 it is the number of its internal identification (INT00000031 is 31). The central makes
 * that number unique and no id is only digits, so it is always a number for a client that has one. Only if data came
 * that broke it (two internal identifications with the same number) does the internal identification go out as it is.
 * A client without one keeps its id; in the public demo every client has one. What goes out comes in as the same client.
 */
function clientIds(state: State) {
  const owners = new Map<string, number>();
  for (const row of state.clients) {
    const number = numberOf(row.internalIdentification);
    if (number !== undefined) owners.set(number, (owners.get(number) ?? 0) + 1);
  }
  return new Map(state.clients.map((row) => {
    const number = numberOf(row.internalIdentification);
    return [row.id, number !== undefined && owners.get(number) === 1 ? number : row.internalIdentification ?? row.id] as const;
  }));
}
/**
 * The client an idCliente stands for. A number: the only client with that number (with two, nobody), or else the client
 * with that id. INT and digits: by the internal identification, as in 0.6. Anything else: by the id (the long one of
 * before 0.6 still comes in). It never throws: a text that is nobody's is answered by whoever asks for it.
 */
function clientOf(state: State, idCliente: string) {
  if (CLIENT_NUMBER.test(idCliente)) {
    const owners = state.clients.filter((row) => numberOf(row.internalIdentification) === idCliente);
    if (owners.length) return owners.length === 1 ? owners[0] : undefined;
  }
  return (INTERNAL_IDENTIFICATION.test(idCliente) ? state.clients.find((row) => row.internalIdentification === idCliente) : undefined) ??
    state.clients.find((row) => row.id === idCliente);
}
/**
 * A cédula or a passport without what only separates it: 001-1234567-8 and 001.1234567.8 are the same one. The web
 * leaves only spaces and hyphens out; the application cannot correct a record, so here nothing but letters and digits
 * counts. What the web takes for the same one is the same one here too.
 */
const documentOf = (value: string) => value.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").toLocaleUpperCase("es");
/** The send of a NumEnvio that the account sees as it stands today; one it does not see is ENE, as one that is not there. */
function visibleByReference(state: State, actor: User, numEnvio: string) {
  const transfer = state.remittances.transfers.find((row) => row.envioReference === numEnvio);
  if (!transfer || !(canSeeOutgoing(state, actor, transfer) || canSeeReceipt(state, actor, transfer))) throw new ProtocolError("ENE", undefined, numEnvio);
  return transfer;
}
/** The client chosen for one side of a send; the error carries the idCliente as it came, as the document says. */
function contactOf(state: State, actor: User, idCliente: string, side: "sender" | "recipient") {
  try { return remittanceClientContact(state, actor, clientOf(state, idCliente)?.id ?? idCliente, side); }
  catch (error) {
    const code = error instanceof DomainError ? CLIENT_ERRORS[error.code] : undefined;
    if (code) throw new ProtocolError(code, undefined, idCliente);
    throw error;
  }
}

export async function registerTextProtocol(app: FastifyInstance, deps: TextProtocolDeps) {
  const sessionOf = async (token: string): Promise<Claims> => {
    if (token === "") throw missing("idSesion");
    if (isShortSessionId(token)) {
      const sid = deps.sessionIds.open(token);
      // Out of any catch: a central that fails is EIC, and the application repeats the petition with this same session.
      const claims = sid ? await deps.claimsOfSession(sid) : undefined;
      if (!claims) throw new ProtocolError("SNE");
      return claims;
    }
    try { return deps.verifyToken(token); }
    catch (error) { throw new ProtocolError((error as { code?: string }).code === "FAST_JWT_EXPIRED" ? "SNA" : "SNE"); }
  };

  async function login(raw: string, now: Date) {
    if (hasLineBreak(raw)) throw invalid("Clave", "La petición no puede llevar saltos de línea");
    const at = raw.indexOf("|");
    if (raw === "" || at === 0) throw missing("Usuario");
    if (at < 0 || raw.length === at + 1) throw missing("Clave");
    // Usuario|Clave, and the application may add its version: Usuario|Clave|3.0. A password may hold pipes, so that
    // has two readings; both are tried, first without the last datum (what an application that sends its version
    // means) and, only if that is not the password, whole. An account whose password is right is never tried twice.
    const email = raw.slice(0, at), rest = raw.slice(at + 1), cut = rest.lastIndexOf("|");
    const versioned = cut >= 0 && isVersion(rest.slice(cut + 1));
    if (versioned && cut === 0) throw missing("Clave");
    let session: Awaited<ReturnType<TextProtocolDeps["signIn"]>> | undefined, refused: unknown;
    for (const password of versioned ? [rest.slice(0, cut), rest] : [rest]) {
      const body = deps.loginBody.safeParse({ email, password });
      if (!body.success) {
        if (refused) break; // The second reading does not fit: the answer is the one of the first.
        throw invalid(body.error.issues[0]?.path[0] === "email" ? "Usuario" : "Clave");
      }
      try { session = await deps.signIn(body.data.email, body.data.password, TEXT_PROTOCOL_CHANNEL); break; }
      catch (error) {
        // The document gives no SPE at the sign-in: an account whose entry was withdrawn cannot come in, and is told why.
        if (error instanceof DomainError && error.code === "ACCESS_REVOKED")
          throw new ProtocolError("UCI", "Su cuenta no tiene permiso para entrar. Pida a Administración que la revise");
        if (!(error instanceof DomainError) || error.code !== "INVALID_CREDENTIALS") throw error;
        refused = error;
      }
    }
    if (!session) throw refused;
    const claims = deps.verifyToken(session.token);
    // By the equivalent path, as the web asks; with a permission, also by its name, as the dispatcher asks.
    const can = async ([method, path]: readonly [string, string], permission?: Parameters<typeof requireRemittancePermission>[1]) => {
      try { const actor = await deps.authenticate(claims, method, path); if (permission) requireRemittancePermission(actor, permission); return "1"; }
      catch (error) { if (error instanceof DomainError) return "0"; throw error; }
    };
    const { id, name, role } = session.user;
    // Since 0.14, at the end, the percentages of Porcentajes, as the other party asked for them: with the same check, so
    // they come empty (never 0.00) exactly when Porcentajes would answer SPE. The state is read only then.
    const fees = await can(...ACCESS.fees) === "1" ? feesRecord(await deps.store.read()) : record("", "", "");
    return okLine(now, deps.sessionIds.seal(claims.sid as string), record(id, name, role, await can(SEND), await can(VIEW), await can(PAY)), protocolStamp(new Date(session.expiresAt)), fees);
  }

  async function logout(claims: Claims, parts: string[], now: Date) {
    namedParameters("logout", parts);
    await deps.store.transaction((state) => {
      recordMutationTrace(state, claims, "/cyp_logout", {}, endOwnAuthSession(state, claims, now), now);
    });
    return okLine(now);
  }

  function clients(state: State, actor: User, parts: string[], now: Date) {
    const input = namedParameters("clients", parts), text = textOf("Texto", input.Texto, 160), page = pageOf(input.Pagina);
    // An idCliente is matched as the protocol resolves it (clientOf): the number, the internal identification or the id.
    const exactId = text ? clientOf(state, text)?.id : undefined;
    const { rows, more } = pageRows(listRemittanceClients(state, actor, text, sideOf(input.Lado), exactId), page);
    if (!rows.length) throw new ProtocolError("CNE", "No hay clientes que mostrar");
    const ids = clientIds(state);
    // Since 0.10 the Identificacion goes fourth, where the application asked for it: idCliente;Codigo;Nombre;Identificacion;Telefono;Direccion.
    return okLine(now, more, rows.map((client) => record(ids.get(client.id) ?? client.id, client.code, client.name, identityOf(client.identification, client.internalIdentification), client.phone, client.address)).join("!"));
  }

  function client(state: State, actor: User, parts: string[], now: Date) {
    const input = namedParameters("client", parts), id = idOf("idCliente", input.idCliente);
    return okLine(now, clientRecord(state, actor, id, sideOf(input.Lado)));
  }
  /** The eight fields of Datos del Cliente: the contact of a send, as the web gives it. */
  function clientRecord(state: State, actor: User, idCliente: string, side: "sender" | "recipient") {
    const contact = contactOf(state, actor, idCliente, side);
    // The contact of a send carries neither the currency nor the internal identification: they are in the client record.
    const saved = state.clients.find((row) => row.id === contact.id);
    return record(clientIds(state).get(contact.id) ?? contact.id, contact.code, contact.name, identityOf(contact.identification, saved?.internalIdentification), contact.phone, contact.cellular, contact.address,
      CURRENCY_IDS[saved?.preferredCurrency ?? "DOP"]);
  }

  /** Listado de Rutas: the routes the web offers for a new client, by name. */
  function routeList(state: State, actor: User, parts: string[], now: Date) {
    namedParameters("routes", parts);
    const rows = remittanceClientRoutes(state, actor).sort((a, b) => a.name.localeCompare(b.name, "es") || (a.id < b.id ? -1 : 1));
    // Something is missing in the central, and asking again does not fix it.
    if (!rows.length) throw new ProtocolError("ORC", "No hay rutas para registrar clientes. Avise al Administrador");
    return okLine(now, rows.map((route) => record(route.id, route.name)).join("!"));
  }

  /**
   * Nuevo Cliente: a client saved before any send (Rardiel, 2026-12-01: the web only saves it within one). The rules of
   * the record are the ones of the web; here, besides, a cédula already there is told with its idCliente, however it is
   * written, and a code of the central is not a cédula. The same petition again answers the record of the client and
   * creates no other. Its row of idempotency keeps only which client it was, never his data.
   */
  async function newClient(claims: Claims, parts: string[], now: Date) {
    const input = namedParameters("newclient", parts), idOperacion = operationOf(input.idOperacion);
    // In the order of the petition, the first that is wrong. What is not seen becomes a space, as in every typed text.
    const typed = { name: typedText(input.Nombre), identification: typedText(input.Identificacion), phone: typedText(input.Telefono), address: typedText(input.Direccion) };
    const names = { name: "Nombre", identification: "Identificacion", phone: "Telefono", address: "Direccion" } as const;
    const { shape } = remittanceClientDraft;
    for (const field of ["name", "identification", "phone", "address"] as const) {
      if (typed[field] === "" && (field === "name" || field === "identification")) throw missing(names[field]);
      const checked = shape[field].safeParse(typed[field]);
      if (!checked.success) throw invalid(names[field], checked.error.issues[0].message);
    }
    if (SYSTEM_CLIENT_CODE.test(documentOf(typed.identification)))
      throw invalid("Identificacion", "Escriba la cédula o el pasaporte del cliente, no un código de la central");
    const routeId = idOf("idRuta", input.idRuta), preferredCurrency = currencyOf("idMoneda", input.idMoneda === "" ? "DOP" : input.idMoneda);
    // The currency counts by its code, and an empty one is the peso: 1, DOP and empty are the same petition.
    const fingerprint = createHash("sha256").update(["newclient", ...parts.slice(1, 7), preferredCurrency].join("|")).digest("hex");
    const [path, permission] = ACCESS.newclient;
    return deps.store.transaction((state) => {
      assertAuthSession(state, claims, claims.sid);
      const actor = currentAccessUser(state, claims);
      authorizeRequest(actor, ...path);
      requireRemittancePermission(actor, permission);
      // Without an idOperacion, the same petition again finds the client it created: CYE with its idCliente.
      const scope = idOperacion && `${TEXT_PROTOCOL_CHANNEL}:${actor.id}:client:${idOperacion}`;
      const existing = scope ? state.idempotency.find((row) => row.id === scope) : undefined;
      if (existing) {
        const { clientId } = existing.response as { clientId: string };
        const idCliente = clientIds(state).get(clientId) ?? clientId;
        if (existing.fingerprint !== fingerprint) throw new ProtocolError("OPD", "Ese idOperacion ya se usó para crear otro cliente. Con esta petición no se creó ninguno", idCliente);
        return okLine(now, clientRecord(state, actor, idCliente, "recipient"));
      }
      if (!remittanceClientRoutes(state, actor).some((route) => route.id === routeId)) throw invalid("idRuta", "Esa ruta no está en el Listado de Rutas del usuario");
      // Before the web looks for it: with two records of the same cédula, the active one is the client.
      const same = state.clients.filter((row) => row.identification && documentOf(row.identification) === documentOf(typed.identification));
      const found = same.find((row) => row.active !== false) ?? same[0];
      if (found) {
        const idCliente = clientIds(state).get(found.id) ?? found.id;
        throw found.active === false ? new ProtocolError("CIN", "Ya hay un cliente inactivo con esa identificación. Pida al Administrador que lo reactive", idCliente) : new ProtocolError("CYE", undefined, idCliente);
      }
      const checkCatalogChanges = guardCatalogChanges(state, actor, path[1]);
      const id = registerRemittanceClient(state, actor, remittanceClientDraft.parse({ ...typed, routeId, preferredCurrency }));
      checkCatalogChanges();
      recordMutationTrace(state, actor, "/cyp_newclient", {}, { id }, now);
      if (scope) state.idempotency.push({ id: scope, fingerprint, response: { protocol: TEXT_PROTOCOL_CHANNEL, clientId: id }, createdAt: now.toISOString() });
      return okLine(now, clientRecord(state, actor, id, "recipient"));
    });
  }

  function quote(state: State, parts: string[], now: Date) {
    const input = namedParameters("quote", parts);
    const sourceCurrency = currencyOf("idMonedaOrigen", input.idMonedaOrigen), destinationCurrency = currencyOf("idMonedaDestino", input.idMonedaDestino);
    const amount = sentAmountOf(input.Monto);
    if (!["", "0", "1", "2"].includes(input.Modo)) throw invalid("Modo");
    const result = quoteRemittance(state, { sourceCurrency, destinationCurrency, amount, amountMode: AMOUNT_MODES[Number(input.Modo)] }, now);
    // Since 0.13, what a credit card adds: its percentage, the surcharge and the total with it (debit adds nothing).
    const card = cardChargeOf(result.totalAmount, "credit", result.quote.creditCardCommissionBps ?? 0);
    return okLine(now, record(moneyText(result.amount), moneyText(result.commissionAmount), moneyText(result.totalAmount), moneyText(result.calculation.payoutAmount),
      percentText(result.commissionBps), moneyText(result.calculation.deliveryCommissionAmount), result.quote.sourceRate, result.quote.destinationRate,
      percentText(card.cardSurchargeBps), moneyText(card.cardSurchargeAmount), moneyText(card.totalAmount)));
  }

  /** Porcentajes: the commission, the delivery charge and the surcharge of a credit card, as the central has them. */
  function fees(state: State, parts: string[], now: Date) {
    namedParameters("fees", parts);
    return okLine(now, feesRecord(state));
  }

  /** Listado de Monedas: the currencies of the central, in its order, for whoever may send, see sends or deliver. */
  async function currencyList(claims: Claims, parts: string[], now: Date) {
    let refused: unknown = new ProtocolError("SPE");
    for (const [path, permission] of CURRENCY_ACCESS) {
      try { requireRemittancePermission(await deps.authenticate(claims, ...path), permission); refused = undefined; break; }
      catch (error) { refused = error; }
    }
    if (refused) throw refused;
    namedParameters("currencies", parts);
    // Since 0.11 idMoneda;Nombre;Codigo: the number first, the Nombre where it was, the code at the end.
    return okLine(now, currencies.map((currency) => record(CURRENCY_IDS[currency], CURRENCY_NAMES[currency], currency)).join("!"));
  }

  /** Tasas Vigentes: the rates a quote made now uses (ratesInForce), all of them or one currency. */
  function rates(state: State, parts: string[], now: Date) {
    const input = namedParameters("rates", parts);
    // Since 0.12 an idMoneda of -1 is all the currencies, as if it came empty: the application asked for it. Only here,
    // not in currencyOf: Cotizar and Registrar Envío need a currency.
    const currency = input.idMoneda === "" || input.idMoneda === "-1" ? undefined : currencyOf("idMoneda", input.idMoneda);
    const rows = ratesInForce(state, now).filter((row) => !currency || row.currency === currency);
    // The Dato of an error that comes from the petition is what came, as with an idCliente.
    if (currency && !rows.length) throw new ProtocolError("TNE", `No hay tasa vigente de ${currency}`, input.idMoneda);
    return okLine(now, rows.map((row) => record(CURRENCY_IDS[row.currency], row.purchaseRate, row.saleRate, row.date.replace(/-/g, ""), protocolStamp(row.changedAt))).join("!"));
  }

  /** The payment as the JSON API takes it. What must be empty with each way of paying is checked here: it is PIN. */
  function paymentOf(input: Record<string, string>): RemittancePaymentInput {
    const method = ({ "1": "cash", "2": "card", "3": "transfer", "4": "deposit" } as const)[input.idForma_Pago as "1" | "2" | "3" | "4"];
    if (!method) throw input.idForma_Pago === "" ? missing("idForma_Pago") : invalid("idForma_Pago");
    const empty = (name: string) => { if (input[name] !== "") throw invalid(name, `El dato ${name} va vacío con esta forma de pago`); };
    if (method !== "card") for (const name of CARD_DATA) empty(name);
    if (method === "cash") {
      for (const name of ["Referencia", "Banco", "Verificado"]) empty(name);
      return input.Recibido === "" ? { method } : { method, tenderedAmount: amountOf("Recibido", input.Recibido) };
    }
    empty("Recibido");
    const reference = textOf("Referencia", input.Referencia, 160), bank = textOf("Banco", input.Banco, 160);
    if (!reference) throw missing("Referencia");
    if (!isPaymentTextDraft(reference)) throw invalid("Referencia");
    if (!isPaymentTextDraft(bank)) throw invalid("Banco");
    if (!["", "0", "1"].includes(input.Verificado)) throw invalid("Verificado");
    // Without `verified` the business answers PAYMENT_NOT_VERIFIED: the code PNV of the document.
    const paid = { method, reference, ...(bank ? { bank } : {}), ...(input.Verificado === "1" ? { verified: true } : {}) };
    if (method !== "card") return paid;
    // A card, as the web takes it: credit always with the holder and the last 4 digits; debit with both or with neither.
    // The holder is checked as it came, as the web does; the full number of a card never comes, only its last 4 digits.
    const cardType = CARD_TYPES[input.idTipoTarjeta];
    if (!cardType) throw input.idTipoTarjeta === "" ? missing("idTipoTarjeta") : invalid("idTipoTarjeta");
    const holder = input.Titular, last4 = input.Ultimos4;
    if (cardType === "debit" && holder === "" && last4 === "") return { ...paid, cardType };
    if (holder === "") throw missing("Titular");
    if (!isCardholderNameDraft(holder) || !/\p{L}/u.test(holder)) throw invalid("Titular", "El dato Titular lleva solo el nombre del titular de la tarjeta, hasta 120 letras");
    if (last4 === "") throw missing("Ultimos4");
    if (!/^[0-9]{4}$/.test(last4)) throw invalid("Ultimos4", "El dato Ultimos4 son solo los últimos 4 dígitos de la tarjeta");
    return { ...paid, cardType, cardholderName: holder.trim(), last4 };
  }

  async function send(claims: Claims, parts: string[], now: Date) {
    const input = namedParameters("send", parts), idOperacion = operationOf(input.idOperacion);
    const senderClientId = idOf("idRemitente", input.idRemitente), recipientClientId = idOf("idDestinatario", input.idDestinatario);
    const sourceCurrency = currencyOf("idMonedaOrigen", input.idMonedaOrigen), destinationCurrency = currencyOf("idMonedaDestino", input.idMonedaDestino);
    const amount = sentAmountOf(input.Monto);
    if (!["0", "1", "2"].includes(input.Modo)) throw input.Modo === "" ? missing("Modo") : invalid("Modo");
    const amountMode = AMOUNT_MODES[Number(input.Modo)];
    const total = amountOf("TotalAPagar", input.TotalAPagar), receive = amountOf("MontoARecibir", input.MontoARecibir);
    const payment = paymentOf(input), note = textOf("Nota", input.Nota, 2000);
    // Everything but the session (and the version of the application, already taken away), character by character:
    // what the document calls «los mismos datos». Without a version it is the text it always was. The currencies count
    // by their code: before 0.11 only codes came in, so the saved fingerprints still hold, and USD or 2 is the same send.
    // The data of a card (0.13) count only when one of them has something: 16 data and the same with three empty ones
    // at the end are the same petition.
    const card = parts.slice(16);
    const fingerprint = createHash("sha256").update([...parts.slice(1, 4), sourceCurrency, destinationCurrency, ...parts.slice(6, 16),
      ...(card.some((value) => value !== "") ? card : [])].join("|")).digest("hex");
    return deps.store.transaction((state) => {
      assertAuthSession(state, claims, claims.sid);
      const actor = currentAccessUser(state, claims);
      authorizeRequest(actor, ...SEND);
      requireRemittancePermission(actor, "remittances.create");
      // Without an idOperacion nothing tells a repetition from another send: the same petition again registers another.
      const scope = idOperacion && `${TEXT_PROTOCOL_CHANNEL}:${actor.id}:${idOperacion}`;
      const existing = scope ? state.idempotency.find((row) => row.id === scope) : undefined;
      if (existing) {
        const saved = existing.response as { envioReference: string; envio: string };
        if (existing.fingerprint !== fingerprint) throw new ProtocolError("OPD", undefined, saved.envioReference);
        return okLine(now, saved.envio);
      }
      // A central that keeps the card encrypted needs its full number, which this protocol never takes. After the
      // idOperacion, so a send already registered is still answered.
      if (deps.cardArchiveRequired && cardArchiveApplies(payment))
        throw new ProtocolError("ORC", "Registre este pago con tarjeta desde la central: esta central guarda la tarjeta protegida");
      // After the idOperacion, as always. An idCliente may come as the number, the internal identification or the long id:
      // the same client by two of them is still the same client, and two equal texts that are nobody's are still MCL.
      const sender = clientOf(state, senderClientId)?.id ?? senderClientId, recipient = clientOf(state, recipientClientId)?.id ?? recipientClientId;
      if (sender === recipient) throw new ProtocolError("MCL");
      contactOf(state, actor, senderClientId, "sender");
      contactOf(state, actor, recipientClientId, "recipient");
      const quoted = quoteRemittance(state, { sourceCurrency, destinationCurrency, amount, amountMode }, now);
      // TotalAPagar is what the sender pays in all: with a credit card, the surcharge too (TotalConTarjeta of Cotizar).
      const paid = payment.method === "card" ? cardChargeOf(quoted.totalAmount, payment.cardType, quoted.quote.creditCardCommissionBps ?? 0).totalAmount : quoted.totalAmount;
      if (paid !== total || quoted.calculation.payoutAmount !== receive) throw new ProtocolError("CCA");
      const checkCatalogChanges = guardCatalogChanges(state, actor, SEND[1]);
      // The principal is the one of the quote: typed as the total or as what the person receives, the Monto is not it.
      const transfer = createRemittance(state, actor, {
        sourceCurrency, destinationCurrency, amount: quoted.amount, senderClientId: sender, recipientClientId: recipient, quote: quoted.quote, note, payment,
        ...(amountMode === "total" ? { requestedTotalAmount: amount } : amountMode === "destination" ? { requestedReceiveAmount: amount } : {}),
      }, deps.systemOperators, now);
      checkCatalogChanges();
      recordMutationTrace(state, actor, "/cyp_send", {}, transfer, now);
      const envio = record(transfer.id, transfer.envioReference, transfer.reciboReference, transfer.operatingCode, protocolStamp(transfer.createdAt),
        moneyText(transfer.amount), moneyText(transfer.commissionAmount), moneyText(totalPaidForTransfer(transfer)), moneyText(payoutOf(transfer)), moneyText(transfer.payment?.changeAmount ?? 0));
      // Kept for as long as the row lives (the document promises seven days at least): the answer of a repeated petition.
      if (scope) state.idempotency.push({ id: scope, fingerprint, response: { protocol: TEXT_PROTOCOL_CHANNEL, transferId: transfer.id, envioReference: transfer.envioReference, envio }, createdAt: now.toISOString() });
      return okLine(now, envio);
    });
  }

  function receipts(state: State, actor: User, parts: string[], now: Date) {
    const input = namedParameters("recs", parts), { from, to } = dateRangeOf(input, now);
    if (!["", "0", "1", "2", "3"].includes(input.idEstado)) throw invalid("idEstado");
    const status = input.idEstado === "" || input.idEstado === "3" ? undefined : input.idEstado;
    const page = pageOf(input.Pagina);
    const visible = state.remittances.transfers.filter((transfer) => {
      if (status !== undefined && STATUS[transfer.status] !== status) return false;
      // The day of the send is the one of the Dominican Republic, as everywhere in the central.
      const date = businessDate(new Date(transfer.createdAt));
      return date >= from && date <= to && canSeeOutgoing(state, actor, transfer);
    }).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0) || b.sequence - a.sequence);
    const { rows, more } = pageRows(visible, page);
    if (!rows.length) throw new ProtocolError("RNE");
    return okLine(now, more, rows.map(receiptOf(state)).join("!"));
  }
  /** The record of a send in Listado de Recibos, Envíos por Entregar and Entregar Envío, with the clients by their idCliente. */
  const receiptOf = (state: State) => {
    const ids = clientIds(state), internal = new Map(state.clients.map((row) => [row.id, row.internalIdentification]));
    return (transfer: Remittance) => receipt(transfer, (id) => ids.get(id) ?? id, internal.get(transfer.recipientClientId));
  };
  const receipt = (transfer: Remittance, idCliente: (id: string) => string, recipientInternal?: string) => record(
    transfer.id, transfer.envioReference, transfer.reciboReference, transfer.operatingCode, protocolStamp(transfer.createdAt), STATUS[transfer.status],
    idCliente(transfer.senderClientId), transfer.senderContact?.name ?? "", idCliente(transfer.recipientClientId), transfer.recipientContact?.name ?? "",
    transfer.recipientContact?.phone || transfer.recipientContact?.cellular || "",
    CURRENCY_IDS[transfer.sourceCurrency], moneyText(transfer.amount), moneyText(transfer.commissionAmount), moneyText(totalPaidForTransfer(transfer)),
    CURRENCY_IDS[transfer.destinationCurrency], moneyText(payoutOf(transfer)), transfer.payment ? METHODS[transfer.payment.method] : "", protocolStamp(transfer.paidAt),
    // The identification the recipient is asked for at the delivery: the copy saved in the send, not the client record of today.
    identityOf(transfer.recipientContact?.identification, recipientInternal));

  /** Envíos Entregados: the sends already delivered that the account sees in Entregas de dinero, by the day of the delivery. */
  function delivered(state: State, actor: User, parts: string[], now: Date) {
    const input = namedParameters("paid", parts), { from, to } = dateRangeOf(input, now), page = pageOf(input.Pagina);
    const visible = state.remittances.transfers.flatMap((transfer) => {
      // A row saved as paid without its date (none is written so today) is left out instead of failing the list.
      if (transfer.status !== "paid" || !transfer.paidAt || !canSeeReceipt(state, actor, transfer)) return [];
      const date = businessDate(new Date(transfer.paidAt));
      return date >= from && date <= to ? [{ transfer, paidAt: transfer.paidAt }] : [];
    }).sort((a, b) => (a.paidAt < b.paidAt ? 1 : a.paidAt > b.paidAt ? -1 : 0) || b.transfer.sequence - a.transfer.sequence);
    const { rows, more } = pageRows(visible, page);
    if (!rows.length) throw new ProtocolError("RNE", "No hay envíos entregados que mostrar");
    const receiptRow = receiptOf(state);
    return okLine(now, more, rows.map((row) => receiptRow(row.transfer)).join("!"));
  }

  /**
   * Datos del Recibo: the record of a send, the company of its receipt and what the printed receipts of the central
   * carry that the record does not. For whoever sees that send in Envíos or in Entregas; nothing of the payment that the
   * paper does not print comes (no reference, bank, holder or digits of a card).
   */
  async function receiptData(claims: Claims, parts: string[], now: Date) {
    // Either permission serves. Only a refusal makes it try the other one: any other failure is not hidden as SPE.
    let actor: User | undefined, refused: unknown = new ProtocolError("SPE");
    for (const [path, permission] of RECEIPT_ACCESS) {
      try { const user = await deps.authenticate(claims, ...path); requireRemittancePermission(user, permission); actor = user; break; }
      catch (error) {
        if (!["FORBIDDEN", "PERMISSION_REQUIRED"].includes(domainCode(error))) throw error;
        refused = error;
      }
    }
    if (!actor) throw refused;
    const input = namedParameters("receipt", parts);
    if (!/^ENV\d{8}$/.test(input.NumEnvio)) throw input.NumEnvio === "" ? missing("NumEnvio") : invalid("NumEnvio");
    const state = await deps.store.read();
    const transfer = visibleByReference(state, actor, input.NumEnvio);
    // «Registrado por» is a name, never an id: the one of the account, as the web takes it (visibleOperatorNames). An
    // account that is not there comes empty, where the paper of the web prints a dash.
    const names = new Map([...deps.systemOperators, ...state.accounts].map((row) => [row.id, row.name]));
    const payment = transfer.payment, cardType = payment?.method === "card" ? payment.cardType : undefined;
    const detail = record(transfer.senderContact?.code ?? "", transfer.recipientContact?.address ?? "", moneyText(transfer.calculation?.deliveryCommissionAmount ?? 0),
      cardType === "credit" ? "1" : cardType === "debit" ? "2" : "", names.get(transfer.registeredBy) ?? "",
      protocolStamp(transfer.cancelledAt), transfer.cancelReason ?? "", transfer.refund?.reference ?? "");
    return okLine(now, receiptOf(state)(transfer), issuerRecord(state, transfer), detail);
  }

  function pending(state: State, actor: User, parts: string[], now: Date) {
    const input = namedParameters("pend", parts), text = textOf("Texto", input.Texto, 160), page = pageOf(input.Pagina);
    // Since 0.8, the sends to one recipient by its idCliente: the application does not have to look for them by the cédula.
    const recipient = input.idDestinatario === "" ? undefined : clientOf(state, idOf("idDestinatario", input.idDestinatario));
    if (input.idDestinatario !== "" && !recipient) throw new ProtocolError("CNE", undefined, input.idDestinatario);
    const found = pendingDeliveries(state, actor, text).filter((transfer) => !recipient || transfer.recipientClientId === recipient.id);
    const { rows, more } = pageRows(found, page);
    if (!rows.length) throw new ProtocolError("RNE", "No hay envíos por entregar");
    return okLine(now, more, rows.map(receiptOf(state)).join("!"));
  }

  async function pay(claims: Claims, parts: string[], now: Date) {
    const input = namedParameters("pay", parts), idOperacion = operationOf(input.idOperacion);
    if (!/^ENV\d{8}$/.test(input.NumEnvio)) throw input.NumEnvio === "" ? missing("NumEnvio") : invalid("NumEnvio");
    const receive = amountOf("MontoARecibir", input.MontoARecibir);
    // With «pay» in front: an idOperacion that was of a send, used again here, is never taken for the same operation.
    const fingerprint = createHash("sha256").update(["pay", ...parts.slice(1)].join("|")).digest("hex");
    return deps.store.transaction((state) => {
      assertAuthSession(state, claims, claims.sid);
      const actor = currentAccessUser(state, claims);
      authorizeRequest(actor, ...PAY);
      requireRemittancePermission(actor, "remittances.pay");
      // The same idOperacion with the same data is the petition whose answer was lost: the saved answer, and nothing
      // leaves the box again. Any other attempt on a send that is already delivered is answered ENP below.
      const scope = idOperacion && `${TEXT_PROTOCOL_CHANNEL}:${actor.id}:${idOperacion}`;
      const existing = scope ? state.idempotency.find((row) => row.id === scope) : undefined;
      if (existing) {
        const saved = existing.response as { envioReference: string; envio: string; transferId?: string };
        if (existing.fingerprint !== fingerprint) throw new ProtocolError("OPD", "Ese idOperacion ya se usó con otros datos", saved.envioReference);
        // The same record again, made now: a delivery is never undone, so only the idCliente may have changed its form
        // (a delivery of 0.7 repeated after 0.8 does not bring the INT back).
        const delivered = state.remittances.transfers.find((row) => row.id === saved.transferId);
        return okLine(now, delivered ? receiptOf(state)(delivered) : saved.envio);
      }
      const transfer = deliverableByReference(state, actor, input.NumEnvio);
      if (!transfer) throw new ProtocolError("ENE", undefined, input.NumEnvio);
      // What the application showed is what leaves the box: a wrong NumEnvio never delivers the money of another send.
      if (payoutOf(transfer) !== receive) throw new ProtocolError("MNC", undefined, input.NumEnvio);
      // Without an idOperacion, a send this same user delivered without one a moment ago is the petition whose answer
      // was lost, as with one: its record, and nothing leaves the box again. Anything else is ENP: «give nothing».
      if (!scope && transfer.status === "paid" && keylessRepeat(state, actor, "pay", transfer.id, now)) return okLine(now, receiptOf(state)(transfer));
      if (transfer.status !== "pending") throw new ProtocolError("ENP", undefined, STATUS[transfer.status]);
      const checkCatalogChanges = guardCatalogChanges(state, actor, PAY[1]), currency = transfer.destinationCurrency;
      try { payRemittance(state, actor, transfer.id, now); }
      catch (error) {
        // Only around the delivery itself: here FORBIDDEN is the recipient out of the route of a collector, and the
        // box is the one of the currency the recipient receives.
        const code = error instanceof DomainError ? error.code : "";
        if (code === "FORBIDDEN")
          throw new ProtocolError("CFR", "El destinatario no es de su ruta", clientIds(state).get(transfer.recipientClientId) ?? transfer.recipientClientId);
        if (code === "CASH_NOT_OPEN") throw new ProtocolError("CNA", `No tiene abierta hoy su Caja de Remesas en ${currency}`, CURRENCY_IDS[currency]);
        if (code === "INSUFFICIENT_CASH") throw new ProtocolError("CSF", `Su Caja de Remesas en ${currency} no tiene fondos para esta entrega`, CURRENCY_IDS[currency]);
        throw error;
      }
      checkCatalogChanges();
      recordMutationTrace(state, actor, "/cyp_pay", {}, transfer, now);
      const envio = receiptOf(state)(transfer);
      const row = scope ?? keylessScope(actor, "pay", transfer.id);
      state.idempotency.push({ id: row, fingerprint, response: { protocol: TEXT_PROTOCOL_CHANNEL, transferId: transfer.id, envioReference: transfer.envioReference, envio }, createdAt: now.toISOString() });
      return okLine(now, envio);
    });
  }

  /**
   * Cancelar Envío: a pending send is cancelled once, and what its sender paid goes back to him. In the order of
   * Entregar Envío, with one check more before the amount: only the operator of the send (the user it is in the name
   * of, who may not be who registered it) or Administración cancels it. The same petition again answers the record of
   * the send; nothing is given back twice. Its row of idempotency is its own: the idOperacion of a send or of a
   * delivery says nothing about a cancellation.
   */
  async function cancel(claims: Claims, parts: string[], now: Date) {
    const input = namedParameters("cancel", parts), idOperacion = operationOf(input.idOperacion);
    if (!/^ENV\d{8}$/.test(input.NumEnvio)) throw input.NumEnvio === "" ? missing("NumEnvio") : invalid("NumEnvio");
    const total = amountOf("TotalAPagar", input.TotalAPagar), reason = textOf("Motivo", input.Motivo, 500);
    if (!reason) throw missing("Motivo");
    const reference = textOf("ReferenciaDevolucion", input.ReferenciaDevolucion, 160);
    if (!isPaymentTextDraft(reference)) throw invalid("ReferenciaDevolucion");
    if (!["", "0", "1"].includes(input.DevolucionVerificada)) throw invalid("DevolucionVerificada");
    const fingerprint = createHash("sha256").update(["cancel", ...parts.slice(1)].join("|")).digest("hex");
    return deps.store.transaction((state) => {
      assertAuthSession(state, claims, claims.sid);
      const actor = currentAccessUser(state, claims);
      authorizeRequest(actor, ...CANCEL);
      requireRemittancePermission(actor, "remittances.cancel");
      const scope = idOperacion && `${TEXT_PROTOCOL_CHANNEL}:${actor.id}:cancel:${idOperacion}`;
      const existing = scope ? state.idempotency.find((row) => row.id === scope) : undefined;
      if (existing) {
        const saved = existing.response as { envioReference: string; envio: string; transferId: string };
        if (existing.fingerprint !== fingerprint) throw new ProtocolError("OPD", "Ese idOperacion ya se usó en otra cancelación. Con esta petición no se canceló nada", saved.envioReference);
        const cancelled = state.remittances.transfers.find((row) => row.id === saved.transferId);
        return okLine(now, cancelled ? receiptOf(state)(cancelled) : saved.envio);
      }
      const transfer = visibleByReference(state, actor, input.NumEnvio);
      // Before the amount: the total of a send is not confirmed to who cannot cancel it.
      if (actor.role !== "admin" && transfer.sendingUserId !== actor.id) throw new ProtocolError("EDO", undefined, input.NumEnvio);
      // What the application showed is what goes back: a wrong NumEnvio never cancels another send.
      if (totalPaidForTransfer(transfer) !== total) throw new ProtocolError("MNC", "El TotalAPagar no es el de ese envío. No se canceló nada", input.NumEnvio);
      // Without an idOperacion, as in Entregar Envío: a send this same user cancelled without one a moment ago answers
      // its record, and nothing is given back twice. Anything else is ENP.
      if (!scope && transfer.status === "cancelled" && keylessRepeat(state, actor, "cancel", transfer.id, now)) return okLine(now, receiptOf(state)(transfer));
      if (transfer.status !== "pending") throw new ProtocolError("ENP", undefined, STATUS[transfer.status]);
      // A payment that was not in cash is given back by the bank or the terminal: its reference, and the word of the
      // user that it is done. With cash (or a send of before, with no payment saved) neither comes: the money leaves the box.
      const inCash = !transfer.payment || transfer.payment.method === "cash", currency = transfer.sourceCurrency;
      if (inCash) {
        if (reference) throw invalid("ReferenciaDevolucion", "El dato ReferenciaDevolucion va vacío cuando el pago fue en efectivo");
        if (input.DevolucionVerificada !== "") throw invalid("DevolucionVerificada", "El dato DevolucionVerificada va vacío cuando el pago fue en efectivo");
      }
      const checkCatalogChanges = guardCatalogChanges(state, actor, CANCEL[1]);
      try {
        // The box is the one of the operator of the send, in the currency the sender paid in, open today: also when
        // the payment was not in cash and nothing leaves it. It is looked at before the refund, so a petition with the
        // two data of the refund empty asks whether the send can be cancelled before the bank gives anything back: PNV
        // is yes.
        currentCash(state, transfer.sendingUserId, currency, now);
        if (!inCash) {
          if (input.DevolucionVerificada !== "1") throw new ProtocolError("PNV", "Falta confirmar que la devolución al remitente ya se hizo");
          if (!reference) throw missing("ReferenciaDevolucion");
        }
        cancelRemittance(state, actor, transfer.id, reason, now, inCash ? undefined : { reference, verified: true });
      } catch (error) {
        const code = domainCode(error);
        if (code === "CASH_NOT_OPEN") throw new ProtocolError("CNA", `No está abierta hoy la Caja de Remesas en ${currency} del usuario a cuyo nombre está el envío`, CURRENCY_IDS[currency]);
        if (code === "INSUFFICIENT_CASH") throw new ProtocolError("CSF", `La Caja de Remesas en ${currency} no tiene fondos para devolver este envío`, CURRENCY_IDS[currency]);
        throw error;
      }
      checkCatalogChanges();
      recordMutationTrace(state, actor, "/cyp_cancel", {}, transfer, now);
      const envio = receiptOf(state)(transfer);
      state.idempotency.push({ id: scope ?? keylessScope(actor, "cancel", transfer.id), fingerprint, response: { protocol: TEXT_PROTOCOL_CHANNEL, transferId: transfer.id, envioReference: transfer.envioReference, envio }, createdAt: now.toISOString() });
      return okLine(now, envio);
    });
  }

  /** Estado de la Caja: the box of the user in each currency of the central, in its order. */
  function cashList(state: State, actor: User, parts: string[], now: Date) {
    namedParameters("cash", parts);
    return okLine(now, currencies.map((currency) => cashRecord(state, actor, currency, now)).join("!"));
  }

  /**
   * What Abrir Caja, Cerrar Caja and Entrega a Caja share, in the order of send and pay: session, account and permission
   * (by the path of the web that does the same, and by name), the idOperacion, the function of the web and its trace.
   * The same petition again answers the record of that currency as it stands then, and nothing is done twice. Without
   * an idOperacion there is no row: opening or closing again answers ECI with the state of now, and cash given again is
   * given twice.
   */
  function cashChange(command: "cashopen" | "cashclose" | "cashadd", claims: Claims, parts: string[], idOperacion: string | undefined, currency: Currency, now: Date,
    change: (state: State, actor: User) => { id: string }) {
    // Everything but the session, with the name of the petition in front and the currency by its code, as in a send:
    // 2 or USD is the same petition.
    const names = PROTOCOL_PARAMETERS[command];
    const fingerprint = createHash("sha256").update([command, ...parts.slice(1).map((value, index) => names[index + 1] === "idMoneda" ? currency : value)].join("|")).digest("hex");
    const [path, permission] = ACCESS[command];
    return deps.store.transaction((state) => {
      assertAuthSession(state, claims, claims.sid);
      const actor = currentAccessUser(state, claims);
      authorizeRequest(actor, ...path);
      requireRemittancePermission(actor, permission);
      // The operations of the box have their own row, apart from the ones of the sends: an idOperacion spent here is
      // never answered in Registrar Envío as a send that was already registered.
      const scope = idOperacion && `${TEXT_PROTOCOL_CHANNEL}:${actor.id}:cash:${idOperacion}`;
      const existing = scope ? state.idempotency.find((row) => row.id === scope) : undefined;
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new ProtocolError("OPD", "Ese idOperacion ya se usó en otra operación de la caja");
        return okLine(now, cashRecord(state, actor, currency, now));
      }
      const checkCatalogChanges = guardCatalogChanges(state, actor, path[1]);
      const changed = change(state, actor);
      checkCatalogChanges();
      recordMutationTrace(state, actor, `/cyp_${command}`, {}, changed, now);
      if (scope) state.idempotency.push({ id: scope, fingerprint, response: { protocol: TEXT_PROTOCOL_CHANNEL, cash: currency, cashId: changed.id }, createdAt: now.toISOString() });
      return okLine(now, cashRecord(state, actor, currency, now));
    });
  }

  /** The Fecha of the box a petition names, as YYYY-MM-DD. */
  const cashDateOf = (value: string) => {
    const date = parseDate(value);
    if (!date) throw value === "" ? missing("Fecha") : invalid("Fecha");
    return date;
  };

  /** Abrir Caja: the box of today of the user himself. A box that is not «sin abrir», or another day, is ECI with its state. */
  async function cashOpen(claims: Claims, parts: string[], now: Date) {
    const input = namedParameters("cashopen", parts), idOperacion = operationOf(input.idOperacion);
    const openingAmount = amountOf("MontoApertura", input.MontoApertura), currency = currencyOf("idMoneda", input.idMoneda), date = cashDateOf(input.Fecha);
    return cashChange("cashopen", claims, parts, idOperacion, currency, now, (state, actor) => {
      // A petition kept from another day opens nothing: only the box of today is opened.
      if (date !== businessDate(now)) throw cashStateError(state, actor, currency, now);
      try { return openRemittanceCash(state, actor, { operatorId: actor.id, currency, openingAmount }, deps.systemOperators, now); }
      catch (error) {
        const code = domainCode(error);
        if (code === "CASH_EXISTS" || code === "PREVIOUS_CASH_OPEN") throw cashStateError(state, actor, currency, now);
        if (code === "OPENING_FIXED") {
          // What the opening has to bring is the close of the box before, less what was discharged.
          const fixed = moneyText(remittanceCashStanding(state, actor, currency, now).fixedOpening ?? 0);
          throw new ProtocolError("MNC", `El monto de apertura tiene que ser ${fixed}: es lo que quedó al cerrar su caja anterior. No se abrió la caja`, fixed);
        }
        throw error;
      }
    });
  }

  /** Cerrar Caja: the box the petition names by its Fecha, never another one. The count has to be the balance. */
  async function cashClose(claims: Claims, parts: string[], now: Date) {
    const input = namedParameters("cashclose", parts), idOperacion = operationOf(input.idOperacion);
    const counted = amountOf("MontoContado", input.MontoContado), discharged = amountOf("MontoDescargo", input.MontoDescargo);
    const currency = currencyOf("idMoneda", input.idMoneda), date = cashDateOf(input.Fecha);
    return cashChange("cashclose", claims, parts, idOperacion, currency, now, (state, actor) => {
      // No box of that Fecha, or one that is already closed: the same for the application, which asks how the box stands.
      const cash = state.remittances.cashSessions.find((row) => row.operatorId === actor.id && row.currency === currency && row.date === date);
      if (!cash) throw cashStateError(state, actor, currency, now);
      try { return closeRemittanceCash(state, actor, cash.id, counted, now, discharged); }
      catch (error) {
        const code = domainCode(error);
        if (code === "CASH_CLOSED") throw cashStateError(state, actor, currency, now);
        if (code === "CASH_UNBALANCED") throw new ProtocolError("MNC", "Lo contado no es el Saldo de la caja. No se cerró la caja", moneyText(cashBalance(state, cash).expected));
        if (code === "DISCHARGE_TOO_HIGH") throw invalid("MontoDescargo", "El MontoDescargo no puede pasar del MontoContado");
        throw error;
      }
    });
  }

  /** Entrega a Caja: cash given to the box of today of the user himself, open. */
  async function cashAdd(claims: Claims, parts: string[], now: Date) {
    const input = namedParameters("cashadd", parts), idOperacion = operationOf(input.idOperacion);
    const amount = sentAmountOf(input.Monto), note = textOf("Nota", input.Nota, 500), currency = currencyOf("idMoneda", input.idMoneda), date = cashDateOf(input.Fecha);
    return cashChange("cashadd", claims, parts, idOperacion, currency, now, (state, actor) => {
      // Only the box of the Fecha the petition names, and only while it is the open box of today: a petition kept from
      // another day gives no cash to the box of today.
      const { standing, cash } = remittanceCashStanding(state, actor, currency, now);
      if (standing !== "open" || !cash || cash.date !== date) throw cashStateError(state, actor, currency, now);
      try { return addRemittanceCash(state, actor, cash.id, { amount, ...(note ? { note } : {}) }, now); }
      catch (error) {
        const code = domainCode(error);
        if (code === "CASH_CLOSED" || code === "CASH_NOT_OPEN") throw cashStateError(state, actor, currency, now);
        throw error;
      }
    });
  }

  async function answer(command: string, request: FastifyRequest, now: Date) {
    if (!(PROTOCOL_COMMANDS as readonly string[]).includes(command)) throw new ProtocolError("PNE");
    const name = command as ProtocolCommand;
    // Every petition comes by GET or by POST. The only exception is the password of the sign-in outside demo mode.
    if (name === "login" && request.method !== "POST" && !deps.passwordByGet) throw invalid(WHOLE_PETITION, "En esta central, Iniciar Sesión solo se acepta por POST");
    const raw = rawParameters(request.method, request.url, request.body);
    if (name === "login") return login(raw, now);
    const parts = withoutVersion(name, raw.split("|"));
    assertOneLine(name, parts);
    const claims = await sessionOf(parts[0]);
    if (name === "logout") return logout(claims, parts, now);
    if (name === "currencies") return currencyList(claims, parts, now);
    if (name === "receipt") return receiptData(claims, parts, now);
    // The permission is asked twice on purpose: by the equivalent path, as the web does, and by its own name, so a
    // change in the table of paths can never leave these petitions open.
    const [path, permission] = ACCESS[name];
    const actor = await deps.authenticate(claims, ...path);
    requireRemittancePermission(actor, permission);
    if (name === "send") return send(claims, parts, now);
    if (name === "pay") return pay(claims, parts, now);
    if (name === "cancel") return cancel(claims, parts, now);
    if (name === "newclient") return newClient(claims, parts, now);
    if (name === "cashopen") return cashOpen(claims, parts, now);
    if (name === "cashclose") return cashClose(claims, parts, now);
    if (name === "cashadd") return cashAdd(claims, parts, now);
    const state = await deps.store.read();
    if (name === "clients") return clients(state, actor, parts, now);
    if (name === "client") return client(state, actor, parts, now);
    if (name === "routes") return routeList(state, actor, parts, now);
    if (name === "quote") return quote(state, parts, now);
    if (name === "pend") return pending(state, actor, parts, now);
    if (name === "rates") return rates(state, parts, now);
    if (name === "fees") return fees(state, parts, now);
    if (name === "cash") return cashList(state, actor, parts, now);
    if (name === "paid") return delivered(state, actor, parts, now);
    if (name === "recs") return receipts(state, actor, parts, now);
    throw new ProtocolError("PNE");
  }

  // Always HTTP 200 and one line of text: the result is in OK or ER, never in the HTTP code.
  const reply200 = (reply: FastifyReply, line: string) => reply.code(200).type("text/plain; charset=utf-8").send(line);
  await app.register(async (scope) => {
    // The body is the petition itself, whatever Content-Type the application's library sends with it (or none).
    scope.addHook("onRequest", async (request) => { if (request.method === "POST") request.headers["content-type"] = "text/plain"; });
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "string" }, (_request, body, done) => done(null, body));
    scope.setErrorHandler((error, request, reply) => {
      const known = protocolErrorOf(error);
      if (known) return reply200(reply, errorLine(new Date(), known));
      const reference = /^[a-zA-Z0-9_-]{1,64}$/.test(request.id) ? request.id : "soporte";
      console.error("Request failed", reference, (error as Error).message);
      return reply200(reply, errorLine(new Date(), new ProtocolError("EIC", `No se pudo completar la operación. Inténtelo de nuevo. Referencia para soporte: ${reference}`)));
    });
    const handler = (command: (request: FastifyRequest) => string) => async (request: FastifyRequest, reply: FastifyReply) => {
      const now = new Date();
      return reply200(reply, await answer(command(request), request, now));
    };
    scope.route({ method: ["GET", "POST"], url: "/cyp_login", exposeHeadRoute: false,
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } }, handler: handler(() => "login") });
    scope.route({ method: ["GET", "POST"], url: "/cyp_:cmd", exposeHeadRoute: false,
      handler: handler((request) => (request.params as { cmd: string }).cmd) });
  });
}
