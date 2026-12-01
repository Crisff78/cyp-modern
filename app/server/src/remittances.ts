import { randomBytes, randomUUID } from "node:crypto";
import { assertAdmin, businessDate, DomainError, type State, type User } from "./domain.js";
import { effectiveAccess, hasRemittancePermission, hasRemittanceAccess, hasRoleExceptions } from "../../shared/access.mjs";
import { cashReceivedForTransfer, isPaymentTextDraft, paymentAmounts, totalPaidForTransfer, PaymentValidationError, type ReceiptIssuer, type RemittancePayment, type RemittancePaymentInput, type RemittanceRefund, type RemittanceRefundInput } from "../../shared/remittances/payment.mjs";
import { appliedRate, type RateKind } from "../../shared/remittances/appliedRate.mjs";

export const currencies = ["DOP", "USD", "EUR"] as const;
export type Currency = (typeof currencies)[number];
// How the money the person receives is rounded (meeting of 29-10-2026): "none" keeps the cents (as before),
// "normal" goes to the nearest whole unit and "up" always to the next whole unit.
export const receiveRoundings = ["none", "normal", "up"] as const;
export type ReceiveRounding = (typeof receiveRoundings)[number];
// Which of the three boxes was typed: what is sent, the total the sender pays, or what the person receives.
export const amountModes = ["source", "total", "destination"] as const;
export type AmountMode = (typeof amountModes)[number];
export type Quote = {
  date: string; sourceRate: string; destinationRate: string; quotedAt?: string;
  sourceRateChangeId?: string; destinationRateChangeId?: string;
  sourceRateChangedAt?: string; destinationRateChangedAt?: string;
  sourceRateDate?: string; destinationRateDate?: string;
  sourceRateKind?: RateKind; destinationRateKind?: RateKind;
  commissionPolicyRevision?: string; managerCommissionBps?: number;
  managerShareBps?: number; deliveryConceptId?: string; deliveryCommissionBps?: number; creditCardCommissionBps?: number; receiveRounding?: ReceiveRounding;
};
// managerCommissionBps: the former percentage of the received amount, kept for history only.
// managerShareBps: what the manager takes of the commission of each send (never of the exchange).
export type CommissionPolicy = { revision: string; transactionCommissionBps: number; managerCommissionBps: number; managerShareBps: number; deliveryCommissionBps?: number; creditCardCommissionBps?: number; receiveRounding: ReceiveRounding; updatedAt?: string; updatedBy?: string };
// Version 1 (before 29-10-2026): manager = % of the received amount, in the destination currency.
// Version 2: manager = % of the commission, in the currency the commission is paid (the sender's).
export type CommissionAllocation = {
  version: 1 | 2; currency: Currency; policyRevision: string; managerCommissionBps: number;
  baseAmount: number; transactionAmount: number; companyAmount: number; managerAmount: number;
  managerId?: string; managerName?: string;
};
// A concept charged at the destination (a home delivery, for example): it is taken from what the person receives.
export type DeliveryConcept = { id: string; name: string; commissionBps: number; active: boolean; updatedAt?: string; updatedBy?: string };
export const NO_DELIVERY_CONCEPT: DeliveryConcept = { id: "sin-comision", name: "Sin comisión", commissionBps: 0, active: true };
// What the company earns with the exchange, in pesos: buying the sender's currency and selling the recipient's.
export type ExchangeGain = {
  currency: "DOP"; sourceAmount: number; destinationAmount: number; totalAmount: number;
  sourcePurchaseRate?: string; sourceSaleRate?: string; destinationPurchaseRate?: string; destinationSaleRate?: string;
};
// Everything of the calculation, written down explicitly so the send can be reviewed years later (version 2).
export type RemittanceCalculation = {
  version: 2; amountMode: AmountMode; requestedAmount: number; convertedAmount: number;
  deliveryConceptId: string; deliveryConceptName: string; deliveryCommissionBps: number; deliveryCommissionAmount: number;
  receiveRounding: ReceiveRounding; roundingAdjustment: number; payoutAmount: number;
  exchangeGain?: ExchangeGain;
};
/** What the person receives: the calculated payout, or the converted amount of a send made before 29-10-2026. */
export const payoutOf = (transfer: { receiveAmount: number; calculation?: RemittanceCalculation }) => transfer.calculation?.payoutAmount ?? transfer.receiveAmount;
export type ExchangeRate = { id: string; currency: Currency; rate: string; purchaseRate?: string; saleRate?: string; date: string; changeId?: string; updatedAt?: string; updatedBy?: string };
export type RateChange = { id: string; currency: Currency; rate: string; purchaseRate?: string; saleRate?: string; date: string; createdAt: string; actorId: string };
export type RemittanceContact = { id: string; code: string; name: string; phone: string; cellular: string; address: string; identification?: string };
// An optional manual annotation, independent of the business commission/cash ledger.
export type ManagerCommission = { managerName: string; amount: number; currency: Currency };
export type Remittance = {
  id: string; sequence: number; envioReference: string; reciboReference: string;
  operatingCode: string; senderClientId: string; recipientClientId: string;
  sendingUserId: string; registeredBy: string; sourceCurrency: Currency;
  destinationCurrency: Currency; amount: number; commissionBps: number;
  commissionAmount: number; totalAmount: number; receiveAmount: number;
  quote: Quote; note: string; status: "pending" | "paid" | "cancelled";
  createdAt: string; paidAt?: string; paidBy?: string;
  cancelledAt?: string; cancelledBy?: string; cancelReason?: string;
  senderContact?: RemittanceContact; recipientContact?: RemittanceContact;
  managerCommission?: ManagerCommission;
  amountDop?: number; requestedReceiveAmount?: number; receiveRoundingDifference?: number;
  commissionAllocation?: CommissionAllocation;
  calculation?: RemittanceCalculation;
  payment?: RemittancePayment; receiptIssuer?: ReceiptIssuer; refund?: RemittanceRefund;
};
export type CashSession = {
  id: string; operatorId: string; currency: Currency; date: string;
  openingAmount: number; openedBy: string; openedAt: string;
  status: "open" | "closed"; closedBy?: string; closedAt?: string; countedAmount?: number;
  // The box whose close this opening carried (Mayo, 26-10-2026); absent for a first box or one saved before.
  carriedFrom?: string;
};
// Additions and withdrawals affect the open box. A discharge is taken only after counting at the close;
// keeping it separate preserves previous closes and avoids subtracting a daytime withdrawal twice.
export type CashMovement = {
  id: string; type: "addition" | "withdrawal" | "discharge"; cashSessionId: string; operatorId: string; currency: Currency;
  amount: number; note?: string; actorId: string; createdAt: string;
};
export type RemittanceEvent = {
  id: string; type: "opened" | "sent" | "paid" | "cancelled" | "closed" | "reopened";
  transferId?: string; cashSessionId: string; operatorId: string; currency: Currency;
  amount: number; actorId: string; createdAt: string; reason?: string;
  refund?: RemittanceRefund;
};
export type RemittanceState = {
  cardArchives?: import("./card-vault.js").ArchivedCard[];
  rates: ExchangeRate[]; transfers: Remittance[];
  cashSessions: CashSession[]; events: RemittanceEvent[]; rateHistory?: RateChange[]; cashMovements?: CashMovement[];
  commissionPolicy?: CommissionPolicy; deliveryConcepts?: DeliveryConcept[];
};
export type QuoteInput = {
  sourceCurrency: Currency; destinationCurrency: Currency; amount: number;
  // Compatibility assertion only: the server always uses the central policy.
  commissionBps?: number;
  amountMode?: AmountMode;
  deliveryConceptId?: string;
  // Percentage entered for this send, in hundredths of a percent; omitted keeps catalog compatibility.
  deliveryCommissionBps?: number;
};
export type CreateRemittanceInput = Omit<QuoteInput, "amountMode"> & {
  senderClientId: string; recipientClientId: string; sendingUserId?: string; quote: Quote; note?: string;
  // Phone typed in the form for the recipient: the number used to locate who receives the money.
  recipientPhone?: string;
  managerCommission?: ManagerCommission;
  // The box that was typed: what the person receives, or the total the sender pays. Neither: what is sent.
  requestedReceiveAmount?: number;
  requestedTotalAmount?: number;
  payment?: RemittancePaymentInput;
};

/** The foot note of a receipt when the central has none written (the same text the web keeps in receipt.ts). */
export const DEFAULT_RECEIPT_FOOTER = "Conserve este recibo. Para consultas o reclamaciones, presente la referencia del envío.";
export function remittanceReceiptIssuer(state: State): ReceiptIssuer {
  const field = (key: string) => typeof state.systemConfig?.[key] === "string" ? (state.systemConfig[key] as string).trim() : "";
  const rawName = field("general.empresa"), name = /^cobros y pagos$/i.test(rawName) ? "" : rawName;
  const logo = field("companyLogoDataUrl"), slogan = field("general.eslogan"), rnc = field("general.rnc");
  return { name, address: field("general.direccion"), phone: field("general.telefono"), email: field("general.correo"),
    ...(slogan ? { slogan } : {}), ...(rnc ? { rnc } : {}),
    footerNote: field("receiptFooterNote") || DEFAULT_RECEIPT_FOOTER,
    ...(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(logo) && logo.length <= 24576 ? { logoDataUrl: logo } : {}) };
}

const fail = (code: string, message: string, status = 422): never => {
  throw new DomainError(code, message, status);
};
export function safeMoney(value: bigint) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    return fail("MONEY_RANGE", "El importe excede el rango monetario permitido.");
  return Number(value);
}
const integerMoney = (value: number, positive = false) => {
  if (!Number.isSafeInteger(value) || value < (positive ? 1 : 0))
    fail("INVALID_AMOUNT", "El importe debe expresarse en centavos enteros válidos.");
  return BigInt(value);
};
const roundHalfUp = (numerator: bigint, denominator: bigint) =>
  (numerator * 2n + denominator) / (denominator * 2n);
// Half away from zero for amounts that may be negative (a gain when sale is under purchase, a rounding adjustment).
const roundSigned = (numerator: bigint, denominator: bigint) =>
  numerator < 0n ? -roundHalfUp(-numerator, denominator) : roundHalfUp(numerator, denominator);
function safeSigned(value: bigint) {
  if (value < -BigInt(Number.MAX_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER))
    return fail("MONEY_RANGE", "El importe excede el rango monetario permitido.");
  return Number(value);
}
/** The money the person receives, in cents, rounded as Administración configured (whole units of the currency). */
function roundPayout(value: bigint, rounding: ReceiveRounding) {
  if (rounding === "normal") return roundHalfUp(value, 100n) * 100n;
  if (rounding === "up") return ((value + 99n) / 100n) * 100n;
  return value;
}
/** The manager's share of the commission that matches a former percentage of the amount (5% total, 2% manager → 40%). */
export const managerShareFromLegacy = (managerCommissionBps: number, transactionCommissionBps: number) =>
  transactionCommissionBps > 0 ? Math.min(10000, Number(roundHalfUp(BigInt(managerCommissionBps) * 10000n, BigInt(transactionCommissionBps)))) : 0;
export function normalizeRate(rate: string) {
  if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(rate))
    return fail("INVALID_RATE", "La tasa debe ser positiva y tener hasta seis decimales.");
  const [whole, decimals = ""] = rate.split(".");
  const scaled = BigInt(whole) * 1_000_000n + BigInt(decimals.padEnd(6, "0"));
  if (scaled <= 0n) return fail("INVALID_RATE", "La tasa debe ser mayor que cero.");
  return `${scaled / 1_000_000n}.${(scaled % 1_000_000n).toString().padStart(6, "0")}`;
}
const scaledRate = (rate: string) => BigInt(normalizeRate(rate).replace(".", ""));
const assertCurrency = (currency: Currency) => {
  if (!currencies.includes(currency)) fail("INVALID_CURRENCY", "Moneda no admitida.");
};
export function getCommissionPolicy(state: State): CommissionPolicy {
  const policy = state.remittances.commissionPolicy;
  if (!policy) return { revision: "default", transactionCommissionBps: 0, managerCommissionBps: 0, managerShareBps: 0, deliveryCommissionBps: 0, creditCardCommissionBps: 0, receiveRounding: "none" };
  const transactionCommissionBps = policy.transactionCommissionBps ?? 0;
  return { ...policy, transactionCommissionBps,
    managerShareBps: policy.managerShareBps ?? managerShareFromLegacy(policy.managerCommissionBps ?? 0, transactionCommissionBps),
    deliveryCommissionBps: policy.deliveryCommissionBps ?? 0, creditCardCommissionBps: policy.creditCardCommissionBps ?? 0, receiveRounding: policy.receiveRounding ?? "none" };
}
/**
 * The commission of each send, the manager's share of it and how the money received is rounded. A request that
 * still sends the former percentage of the amount (managerCommissionBps) gets the matching share of the commission.
 */
export function setCommissionPolicy(state: State, user: User,
  input: Partial<Pick<CommissionPolicy, "transactionCommissionBps" | "managerCommissionBps" | "managerShareBps" | "deliveryCommissionBps" | "creditCardCommissionBps" | "receiveRounding">>, now = new Date()) {
  remittanceOperators(state, user); assertAdmin(user);
  const current = getCommissionPolicy(state);
  const transactionCommissionBps = input.transactionCommissionBps ?? current.transactionCommissionBps;
  const managerCommissionBps = input.managerCommissionBps ?? current.managerCommissionBps;
  const deliveryCommissionBps = input.deliveryCommissionBps ?? current.deliveryCommissionBps ?? 0;
  const creditCardCommissionBps = input.creditCardCommissionBps ?? current.creditCardCommissionBps ?? 0;
  if (!Number.isInteger(creditCardCommissionBps) || creditCardCommissionBps < 0 || creditCardCommissionBps > 10000)
    fail("INVALID_COMMISSION", "El recargo de tarjeta debe estar entre 0% y 100%.");
  if (!Number.isSafeInteger(deliveryCommissionBps) || deliveryCommissionBps < 0 || deliveryCommissionBps >= 10000)
    fail("INVALID_DELIVERY_COMMISSION", "La comisión de entrega debe estar entre 0% y 99.99%.");
  if ([transactionCommissionBps, managerCommissionBps, input.managerShareBps ?? 0].some((value) => !Number.isInteger(value) || value < 0 || value > 10000))
    fail("INVALID_COMMISSION", "Los porcentajes de comisión deben estar entre 0 y 10000 BPS.");
  if (input.managerCommissionBps !== undefined && input.managerShareBps === undefined && managerCommissionBps > transactionCommissionBps)
    fail("COMMISSION_EXCEEDS_TOTAL", "La comisión del gestor no puede superar la comisión total de la transacción.");
  const managerShareBps = input.managerShareBps ?? (input.managerCommissionBps !== undefined ? managerShareFromLegacy(managerCommissionBps, transactionCommissionBps) : current.managerShareBps);
  const receiveRounding = input.receiveRounding ?? current.receiveRounding;
  if (!receiveRoundings.includes(receiveRounding)) fail("INVALID_ROUNDING", "Elige cómo se redondea lo que recibe la persona.");
  if (current.managerCommissionBps === managerCommissionBps && current.transactionCommissionBps === transactionCommissionBps &&
      current.managerShareBps === managerShareBps && current.deliveryCommissionBps === deliveryCommissionBps && current.creditCardCommissionBps === creditCardCommissionBps && current.receiveRounding === receiveRounding) return current;
  return state.remittances.commissionPolicy = { revision: randomUUID(), transactionCommissionBps, managerCommissionBps, managerShareBps, deliveryCommissionBps, creditCardCommissionBps, receiveRounding, updatedAt: now.toISOString(), updatedBy: user.id };
}
/** Concepts charged at the destination, in their order; «Sin comisión» always first and never stored. */
export function deliveryConcepts(state: State) {
  return [NO_DELIVERY_CONCEPT, ...[...(state.remittances.deliveryConcepts ?? [])].sort((a, b) => a.name.localeCompare(b.name, "es") || a.id.localeCompare(b.id))];
}
function deliveryConcept(state: State, id?: string) {
  if (!id || id === NO_DELIVERY_CONCEPT.id) return NO_DELIVERY_CONCEPT;
  const concept = state.remittances.deliveryConcepts?.find((row) => row.id === id);
  if (!concept || !concept.active) return fail("DELIVERY_CONCEPT_UNAVAILABLE", "La comisión de entrega elegida ya no está disponible. Elige otra y vuelve a calcular.", 409);
  return concept;
}
function deliveryCommission(state: State, input: QuoteInput) {
  const configured = getCommissionPolicy(state).deliveryCommissionBps ?? 0;
  if (!Number.isSafeInteger(configured) || configured < 0 || configured >= 10000)
    fail("INVALID_DELIVERY_COMMISSION", "Un administrador debe revisar la comisión de entrega configurada.");
  // Former clients can assert the percentage; they cannot override the saved configuration.
  if ((input.deliveryCommissionBps !== undefined && input.deliveryCommissionBps !== configured) ||
      (input.deliveryConceptId !== undefined && deliveryConcept(state, input.deliveryConceptId).commissionBps !== configured))
    fail("COMMISSION_POLICY_MISMATCH", "La comisión de entrega se toma de Comisiones de remesas. Actualiza y vuelve a cotizar.", 409);
  return configured === 0 ? NO_DELIVERY_CONCEPT : {
    id: "comision-entrega-configurada", name: "Comisión de entrega", commissionBps: configured, active: true,
  };
}
/** Administración adds or changes a concept of commission at the destination. «Sin comisión» cannot be changed. */
export function saveDeliveryConcept(state: State, user: User, input: { id?: string; name: string; commissionBps: number; active: boolean }, now = new Date()) {
  remittanceOperators(state, user); assertAdmin(user);
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name || name.length > 80) fail("INVALID_CONCEPT", "Escribe el nombre del concepto (hasta 80 caracteres).");
  if (!Number.isInteger(input.commissionBps) || input.commissionBps < 0 || input.commissionBps >= 10000)
    fail("INVALID_CONCEPT", "El porcentaje de la comisión de entrega debe ser de 0% a menos de 100%.");
  const fold = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase("es");
  if (input.id === NO_DELIVERY_CONCEPT.id || fold(name) === fold(NO_DELIVERY_CONCEPT.name))
    fail("CONCEPT_RESERVED", "«Sin comisión» ya existe y no se puede cambiar.");
  const concepts = state.remittances.deliveryConcepts ??= [];
  if (concepts.some((row) => row.id !== input.id && fold(row.name) === fold(name))) fail("CONCEPT_EXISTS", "Ya hay un concepto con ese nombre.", 409);
  const existing = input.id ? concepts.find((row) => row.id === input.id) : undefined;
  if (input.id && !existing) return fail("CONCEPT_NOT_FOUND", "Concepto no encontrado.", 404);
  if (existing && existing.name === name && existing.commissionBps === input.commissionBps && existing.active === input.active) return existing;
  const stamp = { updatedAt: now.toISOString(), updatedBy: user.id };
  if (existing) return Object.assign(existing, { name, commissionBps: input.commissionBps, active: input.active, ...stamp });
  const concept: DeliveryConcept = { id: randomUUID(), name, commissionBps: input.commissionBps, active: input.active, ...stamp };
  concepts.push(concept);
  return concept;
}
function manualManagerCommission(value: ManagerCommission | undefined): ManagerCommission | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3 ||
      Object.keys(value).some((key) => !["managerName", "amount", "currency"].includes(key)) ||
      typeof value.managerName !== "string" || !value.managerName.trim() || value.managerName.trim().length > 160 ||
      !Number.isSafeInteger(value.amount) || value.amount < 0 || !currencies.includes(value.currency))
    return fail("INVALID_MANAGER_COMMISSION", "Indica el gestor (hasta 160 caracteres), la moneda y una comisión manual en centavos enteros seguros.");
  return { managerName: value.managerName.trim(), amount: value.amount, currency: value.currency };
}
function latestRate(state: State, currency: Currency, date: string) {
  return state.remittances.rates.filter((rate) => rate.currency === currency && rate.date <= date)
    .sort((a, b) => b.date.localeCompare(a.date) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || b.id.localeCompare(a.id))[0];
}
function effectiveRate(state: State, currency: Currency, date: string, side: "source" | "destination") {
  assertCurrency(currency);
  // DOP is the accounting bridge, not a foreign currency with a fallback price.
  const rate = latestRate(state, currency, date);
  if (currency === "DOP") return { ...appliedRate(rate, currency, side), date: rate?.date ?? date, changeId: rate?.changeId, changedAt: rate?.updatedAt };
  if (!rate) return fail("RATE_MISSING", `No hay una tasa registrada de ${currency} vigente al ${date}. Registra una tasa antes de cotizar.`, 409);
  const applied = appliedRate(rate, currency, side);
  return { rate: normalizeRate(applied.rate), kind: applied.kind, date: rate.date, changeId: rate.changeId, changedAt: rate.updatedAt,
    purchaseRate: rate.purchaseRate === undefined ? undefined : normalizeRate(rate.purchaseRate), saleRate: rate.saleRate === undefined ? undefined : normalizeRate(rate.saleRate) };
}
/**
 * Tasas Vigentes of the text protocol (version 0.9): the rate of each currency that a quote made now would use, by
 * effectiveRate itself and with the business date of quoteRemittance, so it is always what Cotizar uses. The purchase
 * rate is used when the sender pays in that currency and the sale rate when the recipient receives it (a former single
 * rate is both). With the date of the rate in force (it may be of an earlier day) and when it was last changed. A
 * currency without a rate in force is left out; the peso is always 1, dated today when it has no rate of its own.
 */
export function ratesInForce(state: State, now = new Date()) {
  const date = businessDate(now);
  return currencies.flatMap((currency) => {
    if (currency !== "DOP" && !latestRate(state, currency, date)) return [];
    const bought = effectiveRate(state, currency, date, "source"), sold = effectiveRate(state, currency, date, "destination");
    return [{ currency, purchaseRate: normalizeRate(bought.rate), saleRate: normalizeRate(sold.rate), date: bought.date, changedAt: bought.changedAt }];
  });
}
/**
 * The company's gain with the exchange, in pesos (meeting of 29-10-2026): it buys the sender's currency at the purchase
 * rate and sells the recipient's at the sale rate. Each leg earns the difference between sale and purchase registered for
 * that rate. Pesos and a former single rate earn nothing on that leg; dollars to dollars earn on both (Rardiel, 30-10-2026).
 */
function exchangeGainOf(amount: bigint, converted: bigint,
  source: { kind?: RateKind; purchaseRate?: string; saleRate?: string }, destination: { kind?: RateKind; purchaseRate?: string; saleRate?: string }): ExchangeGain {
  const leg = (units: bigint, rate: typeof source, kind: RateKind) => rate.kind === kind && rate.purchaseRate !== undefined && rate.saleRate !== undefined
    ? { gain: roundSigned(units * (scaledRate(rate.saleRate) - scaledRate(rate.purchaseRate)), 1_000_000n), purchaseRate: rate.purchaseRate, saleRate: rate.saleRate } : undefined;
  const bought = leg(amount, source, "purchase"), sold = leg(converted, destination, "sale");
  const sourceAmount = bought?.gain ?? 0n, destinationAmount = sold?.gain ?? 0n;
  return { currency: "DOP", sourceAmount: safeSigned(sourceAmount), destinationAmount: safeSigned(destinationAmount), totalAmount: safeSigned(sourceAmount + destinationAmount),
    ...(bought ? { sourcePurchaseRate: bought.purchaseRate, sourceSaleRate: bought.saleRate } : {}),
    ...(sold ? { destinationPurchaseRate: sold.purchaseRate, destinationSaleRate: sold.saleRate } : {}) };
}
/**
 * The three boxes of the send (meeting of 29-10-2026). Whatever is typed, everything goes through pesos:
 * - what is sent: the commission is added to it and paid by the sender (1,000 + 200 = 1,200);
 * - the total the sender pays: the commission is taken out of it and the rest is sent;
 * - what the person receives: back through the rates, then the commission is added.
 * The commission at the destination is taken from what the person receives and the result is rounded as configured.
 * The manager takes his share of the commission only; the company keeps the rest of it and the exchange gain.
 */
export function quoteRemittance(state: State, input: QuoteInput, now = new Date()) {
  const requested = integerMoney(input.amount, true);
  const mode: AmountMode = input.amountMode ?? "source";
  if (!amountModes.includes(mode)) fail("INVALID_AMOUNT_MODE", "Escribe lo que se envía, el total que paga o lo que recibe la persona.");
  if (input.commissionBps !== undefined && (!Number.isInteger(input.commissionBps) || input.commissionBps < 0 || input.commissionBps > 10000))
    fail("INVALID_COMMISSION", "La comisión debe estar entre 0 y 10000 BPS.");
  const date = businessDate(now);
  const source = effectiveRate(state, input.sourceCurrency, date, "source");
  const destination = effectiveRate(state, input.destinationCurrency, date, "destination");
  const sourceRate = source.rate, destinationRate = destination.rate;
  const sourceUnits = scaledRate(sourceRate), destinationUnits = scaledRate(destinationRate);
  const policy = getCommissionPolicy(state);
  if (!Number.isInteger(policy.managerShareBps) || policy.managerShareBps < 0 || policy.managerShareBps > 10000)
    fail("COMMISSION_EXCEEDS_TOTAL", "Un administrador debe revisar la configuración: la parte del gestor debe estar entre 0% y 100% de la comisión.");
  if (input.commissionBps !== undefined && input.commissionBps !== policy.transactionCommissionBps)
    fail("COMMISSION_POLICY_MISMATCH", "La comisión se toma de la configuración guardada. Actualiza y vuelve a cotizar.", 409);
  const commissionBps = policy.transactionCommissionBps;
  const concept = deliveryCommission(state, input);
  const deliveryBps = BigInt(concept.commissionBps);
  const commissionOf = (value: bigint) => roundHalfUp(value * BigInt(commissionBps), 10000n);
  let amount: bigint;
  if (mode === "destination") {
    // Back from what the person receives: the commission at the destination first, then the rates.
    const gross = roundHalfUp(requested * 10000n, 10000n - deliveryBps);
    amount = roundHalfUp(gross * destinationUnits, sourceUnits);
  } else if (mode === "total") {
    // The largest amount whose commission still fits in the total the sender pays.
    amount = requested * 10000n / (10000n + BigInt(commissionBps));
    while (amount + 1n + commissionOf(amount + 1n) <= requested) amount += 1n;
    while (amount > 0n && amount + commissionOf(amount) > requested) amount -= 1n;
    if (amount === 0n) fail("AMOUNT_TOO_SMALL", "El total no alcanza para enviar dinero y pagar la comisión.");
  } else amount = requested;
  integerMoney(safeMoney(amount), true);
  const commissionAmount = safeMoney(commissionOf(amount));
  const converted = roundHalfUp(amount * sourceUnits, destinationUnits);
  const receiveAmount = safeMoney(converted);
  if (receiveAmount === 0) fail("AMOUNT_TOO_SMALL", "El importe recibido se redondea a cero.");
  const deliveryCommissionAmount = roundHalfUp(converted * deliveryBps, 10000n);
  const net = converted - deliveryCommissionAmount;
  const payout = roundPayout(net, policy.receiveRounding);
  if (payout <= 0n) fail("AMOUNT_TOO_SMALL", "Lo que recibe la persona se queda en cero después de la comisión de entrega.");
  const managerAmount = roundHalfUp(BigInt(commissionAmount) * BigInt(policy.managerShareBps), 10000n);
  const commissionAllocation: CommissionAllocation = { version: 2, currency: input.sourceCurrency, policyRevision: policy.revision,
    managerCommissionBps: policy.managerShareBps, baseAmount: commissionAmount, transactionAmount: commissionAmount,
    managerAmount: safeMoney(managerAmount), companyAmount: safeMoney(BigInt(commissionAmount) - managerAmount) };
  const calculation: RemittanceCalculation = { version: 2, amountMode: mode, requestedAmount: input.amount, convertedAmount: receiveAmount,
    deliveryConceptId: concept.id, deliveryConceptName: concept.name, deliveryCommissionBps: concept.commissionBps, deliveryCommissionAmount: safeMoney(deliveryCommissionAmount),
    receiveRounding: policy.receiveRounding, roundingAdjustment: safeSigned(payout - net), payoutAmount: safeMoney(payout),
    exchangeGain: exchangeGainOf(amount, converted, source, destination) };
  // Very large legacy quotes may be representable in the currency pair but not DOP.
  // Leave that indicative equivalent unavailable rather than corrupting a valid quote.
  const dop = roundHalfUp(amount * sourceUnits, 1_000_000n);
  // The former fields of a received amount typed in, for a send without commission at the destination nor rounding.
  const formerDestination = mode === "destination" && deliveryBps === 0n && policy.receiveRounding === "none";
  return {
    sourceCurrency: input.sourceCurrency, destinationCurrency: input.destinationCurrency, amount: safeMoney(amount), commissionBps,
    ...(dop <= BigInt(Number.MAX_SAFE_INTEGER) ? { amountDop: safeMoney(dop) } : {}), commissionAllocation, calculation,
    ...(formerDestination ? { requestedReceiveAmount: input.amount, receiveRoundingDifference: receiveAmount - input.amount } : {}),
    commissionAmount, totalAmount: safeMoney(amount + BigInt(commissionAmount)),
    receiveAmount, quote: { date, sourceRate, destinationRate, quotedAt: now.toISOString(),
      sourceRateDate: source.date, destinationRateDate: destination.date,
      sourceRateKind: source.kind, destinationRateKind: destination.kind,
      commissionPolicyRevision: policy.revision, managerShareBps: policy.managerShareBps,
      deliveryConceptId: concept.id, deliveryCommissionBps: concept.commissionBps, creditCardCommissionBps: policy.creditCardCommissionBps ?? 0, receiveRounding: policy.receiveRounding,
      ...(source.changeId ? { sourceRateChangeId: source.changeId } : {}),
      ...(destination.changeId ? { destinationRateChangeId: destination.changeId } : {}),
      ...(source.changedAt ? { sourceRateChangedAt: source.changedAt } : {}),
      ...(destination.changedAt ? { destinationRateChangedAt: destination.changedAt } : {}),
    },
  };
}
export function setDailyRate(state: State, user: User, input: Pick<ExchangeRate, "currency" | "rate" | "date" | "purchaseRate" | "saleRate">, now = new Date()) {
  remittanceOperators(state, user);
  assertAdmin(user);
  assertCurrency(input.currency);
  if (input.date !== businessDate(now)) fail("RATE_DATE", "Solo puedes registrar tasas de la fecha de negocio actual.");
  const rate = normalizeRate(input.rate);
  if (input.currency === "DOP" && rate !== "1.000000") fail("DOP_RATE", "La tasa DOP debe ser uno.");
  const existing = state.remittances.rates.find((r) => r.currency === input.currency && r.date === input.date);
  if ((input.purchaseRate === undefined) !== (input.saleRate === undefined)) fail("RATE_PAIR_REQUIRED", "Registra compra y venta juntas.");
  const purchaseRate = input.purchaseRate === undefined ? existing?.purchaseRate : normalizeRate(input.purchaseRate);
  const saleRate = input.saleRate === undefined ? existing?.saleRate : normalizeRate(input.saleRate);
  if (input.currency === "DOP" && ((purchaseRate !== undefined && purchaseRate !== "1.000000") || (saleRate !== undefined && saleRate !== "1.000000")))
    fail("DOP_RATE", "Las tasas de compra y venta de DOP deben ser uno.");
  const commercial = purchaseRate !== undefined && saleRate !== undefined ? { purchaseRate, saleRate } : {};
  // A retry/no-op does not manufacture a change. A legacy rate obtains its first
  // known timestamp only when explicitly confirmed; its earlier time stays unknown.
  if (existing?.changeId && existing.rate === rate && existing.purchaseRate === purchaseRate && existing.saleRate === saleRate) return existing;
  const change: RateChange = { id: randomUUID(), currency: input.currency, date: input.date, rate, ...commercial, createdAt: now.toISOString(), actorId: user.id };
  (state.remittances.rateHistory ??= []).push(change);
  const metadata = { changeId: change.id, updatedAt: change.createdAt, updatedBy: change.actorId };
  if (existing) { Object.assign(existing, { rate, ...commercial, ...metadata }); return existing; }
  const row = { currency: input.currency, date: input.date, rate, ...commercial, id: randomUUID(), ...metadata };
  state.remittances.rates.push(row);
  return row;
}
// Office desks (Usuario, Cajero) serve any client and see only their own business.
const isRemittanceDesk = (role: string) => role === "cashier";
export function remittanceOperators(state: State, user: User, systemOperators: User[] = []) {
  const account = state.accounts.find((a) => a.id === user.id);
  if (account && (account.status !== "active" || account.role !== user.role || account.collectorId !== user.collectorId))
    fail("SESSION_EXPIRED", "La cuenta cambió. Inicia sesión de nuevo.", 401);
  // Only the business identity: the token payload also carries session fields.
  const self: User = { id: user.id, name: user.name, role: user.role, ...(user.collectorId ? { collectorId: user.collectorId } : {}) };
  if (user.access) self.access = user.access;
  if (user.role !== "admin") return user.role === "collector" || ((isRemittanceDesk(user.role) || hasRoleExceptions(user)) && hasRemittanceAccess(user)) ? [self] : [];
  const accounts: User[] = state.accounts.filter((a) => a.status === "active" && (a.role === "admin" || a.role === "collector" || (isRemittanceDesk(a.role) && hasRemittanceAccess({ role: a.role, access: effectiveAccess(a.role, a) })))).map((a) => ({
    id: a.id, name: a.name, role: a.role, ...(a.collectorId ? { collectorId: a.collectorId } : {}),
    access: effectiveAccess(a.role, a),
  }));
  return [...new Map([...systemOperators, ...accounts, self].map((operator) => [operator.id, operator])).values()];
}
function operator(state: State, user: User, id: string, systemOperators: User[]) {
  const result = remittanceOperators(state, user, systemOperators).find((o) => o.id === id);
  if (!result) return fail("OPERATOR_FORBIDDEN", "Selecciona un operador activo autorizado.", 403);
  if (result.role === "collector" && !state.collectors.some((collector) => collector.id === result.collectorId && collector.active !== false))
    return fail("OPERATOR_INACTIVE", "El cobrador de este operador está inactivo o no existe.", 409);
  return result;
}
function clientInRoute(state: State, user: User, clientId: string) {
  if (user.role === "admin") return true;
  if (isRemittanceDesk(user.role) && hasRemittanceAccess(user)) return true;
  if (user.role !== "collector" && hasRoleExceptions(user) && hasRemittanceAccess(user)) return true;
  const client = state.clients.find((c) => c.id === clientId);
  return !!client && state.routes.some((r) => r.id === client.routeId && r.collectorId === user.collectorId);
}
// Supervision reads every operation, like administration; its permissions never include
// paying, cancelling or closing, and the API keeps it read-only.
const readsAllOperations = (user: User) => user.role === "admin" || user.role === "supervisor";
export function canSeeOutgoing(state: State, user: User, transfer: Remittance) {
  if (!hasRemittancePermission(user, "remittances.view")) return false;
  if (isRemittanceDesk(user.role)) return transfer.sendingUserId === user.id;
  return readsAllOperations(user) || transfer.sendingUserId === user.id || clientInRoute(state, user, transfer.senderClientId);
}
export function canSeeReceipt(state: State, user: User, transfer: Remittance) {
  if (!hasRemittancePermission(user, "remittances.receipts")) return false;
  if (isRemittanceDesk(user.role)) return transfer.status === "pending" || transfer.paidBy === user.id;
  return readsAllOperations(user) || clientInRoute(state, user, transfer.recipientClientId);
}
export function canReportTransfer(state: State, user: User, transfer: Remittance) {
  if (isRemittanceDesk(user.role)) return transfer.sendingUserId === user.id || transfer.paidBy === user.id;
  return readsAllOperations(user) || transfer.sendingUserId === user.id || clientInRoute(state, user, transfer.senderClientId) || clientInRoute(state, user, transfer.recipientClientId);
}
/**
 * The send with that number, for the account that asks to deliver it: one it sees, or one it would see if the send
 * were still pending (a Cajero stops seeing a send that another one delivered or that was cancelled). So «it is no
 * longer pending» can be told apart from «it is not yours to see».
 */
export function deliverableByReference(state: State, user: User, envioReference: string) {
  const transfer = state.remittances.transfers.find((row) => row.envioReference === envioReference);
  return transfer && (canSeeOutgoing(state, user, transfer) || canSeeReceipt(state, user, { ...transfer, status: "pending" })) ? transfer : undefined;
}
export function visibleRemittanceResult<T>(user: User, value: T): T {
  if (hasRemittancePermission(user, "remittances.commissions.view") || !value || typeof value !== "object" || Array.isArray(value)) return value;
  const result = structuredClone(value) as Record<string, unknown>;
  delete result.commissionAllocation; delete result.managerCommission;
  if (result.quote && typeof result.quote === "object") { delete (result.quote as Record<string, unknown>).managerCommissionBps; delete (result.quote as Record<string, unknown>).managerShareBps; }
  // What the company earns with the exchange is seen with the commissions, like the manager's share.
  if (result.calculation && typeof result.calculation === "object") delete (result.calculation as Record<string, unknown>).exchangeGain;
  return result as T;
}
export function transferView(state: State, user: User, transfer: Remittance) {
  return visibleRemittanceResult(user, {
    ...transfer,
    ...(state.remittances.cardArchives?.some((row) => row.transferId === transfer.id && Date.parse(row.expiresAt) > Date.now()) ? { cardStored: true } : {}),
    canPay: hasRemittancePermission(user, "remittances.pay") && transfer.status === "pending" && canSeeReceipt(state, user, transfer),
    canCancel: hasRemittancePermission(user, "remittances.cancel") && transfer.status === "pending" && (user.role === "admin" || transfer.sendingUserId === user.id),
  });
}
export function cashBalance(state: State, cash: CashSession) {
  const sums = { sent: 0n, cancelled: 0n, paid: 0n };
  for (const event of state.remittances.events) {
    if (event.cashSessionId === cash.id && event.type in sums)
      sums[event.type as keyof typeof sums] += BigInt(event.amount);
  }
  const moved = { addition: 0n, withdrawal: 0n, discharge: 0n };
  for (const movement of state.remittances.cashMovements ?? []) if (movement.cashSessionId === cash.id) moved[movement.type] += BigInt(movement.amount);
  return {
    sentTotal: safeMoney(sums.sent), cancelRefund: safeMoney(sums.cancelled), paid: safeMoney(sums.paid),
    added: safeMoney(moved.addition), withdrawn: safeMoney(moved.withdrawal), discharged: safeMoney(moved.discharge),
    expected: safeMoney(BigInt(cash.openingAmount) + moved.addition + sums.sent - sums.cancelled - sums.paid - moved.withdrawal),
  };
}
/** What the next opening of this operator and currency brings: the close of his last box before `date`, less what was
 *  discharged; undefined when there is no box before or it is still open (that one has to be closed first). */
export function remittanceOpeningCarry(state: State, operatorId: string, currency: Currency, date: string) {
  const previous = state.remittances.cashSessions.filter((c) => c.operatorId === operatorId && c.currency === currency && c.date < date)
    .sort((a, b) => b.date.localeCompare(a.date) || b.openedAt.localeCompare(a.openedAt) || b.id.localeCompare(a.id))[0];
  if (!previous || previous.status !== "closed" || previous.countedAmount === undefined) return undefined;
  return { cashId: previous.id, date: previous.date, amount: safeMoney(BigInt(previous.countedAmount) - BigInt(cashBalance(state, previous).discharged)) };
}
export type CashStanding = "none" | "open" | "closedToday" | "previousOpen";
/**
 * How the box of a user stands in one currency, by the rules of openRemittanceCash and currentCash, in the order the
 * web tells them apart (cashNotice): the one of today decides (open, or closed and then no other opens today); with
 * none of today, the oldest left open from an earlier day, which has to be closed first; with none of them,
 * `fixedOpening` is what the next opening has to bring (OPENING_FIXED), undefined when any amount is taken.
 */
export function remittanceCashStanding(state: State, user: User, currency: Currency, now = new Date()): { standing: CashStanding; cash?: CashSession; fixedOpening?: number } {
  const date = businessDate(now), own = state.remittances.cashSessions.filter((c) => c.operatorId === user.id && c.currency === currency);
  const today = own.find((c) => c.date === date);
  if (today) return { standing: today.status === "open" ? "open" : "closedToday", cash: today };
  const earlier = own.filter((c) => c.status === "open" && c.date < date).sort((a, b) => a.date.localeCompare(b.date))[0];
  if (earlier) return { standing: "previousOpen", cash: earlier };
  const carry = remittanceOpeningCarry(state, user.id, currency, date);
  return { standing: "none", ...(carry && (carry.amount !== 0 || !hasRemittancePermission(user, "remittances.cash.opening.edit")) ? { fixedOpening: carry.amount } : {}) };
}
export const cashView = (state: State, user: User, cash: CashSession) => {
  const balance = cashBalance(state, cash);
  return {
    ...cash, ...balance,
    // What passes to the next opening: the count at the close less the discharge.
    ...(cash.status === "closed" && cash.countedAmount !== undefined ? { carry: safeMoney(BigInt(cash.countedAmount) - BigInt(balance.discharged)) } : {}),
    canClose: hasRemittancePermission(user, "remittances.cash.close") && cash.status === "open" && (user.role === "admin" || cash.operatorId === user.id),
    canAdd: cash.status === "open" && canOpenCashOf(user, cash.operatorId),
    canWithdraw: cash.status === "open" && hasRemittancePermission(user, "remittances.cash.close") && (user.role === "admin" || cash.operatorId === user.id),
    movements: (state.remittances.cashMovements ?? []).filter((movement) => movement.cashSessionId === cash.id)
      .map(({ id, type, amount, note, actorId, createdAt }) => ({ id, type, amount, note, actorId, createdAt })),
  };
};
// Administración opens (and adds to) any box; a cashier with the permission, only his own.
const canOpenCashOf = (user: User, operatorId: string) => hasRemittancePermission(user, "remittances.cash.open") && (user.role === "admin" || operatorId === user.id);
function assertCashMovement(state: State, cash: CashSession, type: "sent" | "paid" | "cancelled", amount: number) {
  const balance = cashBalance(state, cash);
  const total = type === "sent" ? balance.sentTotal : type === "paid" ? balance.paid : balance.cancelRefund;
  safeMoney(BigInt(total) + BigInt(amount));
  safeMoney(BigInt(balance.expected) + (type === "sent" ? BigInt(amount) : -BigInt(amount)));
}
function addEvent(state: State, user: User, cash: CashSession, type: RemittanceEvent["type"], amount: number, now: Date, transferId?: string, reason?: string, refund?: RemittanceRefund) {
  // Los cierres y reaperturas deben conservar su orden aun dentro del mismo milisegundo.
  const last = type === "closed" ? state.remittances.events.filter(event => event.cashSessionId === cash.id)
    .reduce((max, event) => Math.max(max, Date.parse(event.createdAt)), 0) : 0;
  state.remittances.events.push({
    id: randomUUID(), type, cashSessionId: cash.id, operatorId: cash.operatorId, currency: cash.currency,
    amount, actorId: user.id, createdAt: new Date(Math.max(now.getTime(), last ? last + 1 : 0)).toISOString(), ...(transferId ? { transferId } : {}), ...(reason ? { reason } : {}), ...(refund ? { refund } : {}),
  });
}
export function currentCash(state: State, operatorId: string, currency: Currency, now: Date) {
  const cash = state.remittances.cashSessions.find((c) => c.operatorId === operatorId && c.currency === currency && c.date === businessDate(now));
  if (!cash || cash.status !== "open") return fail("CASH_NOT_OPEN", "Abre la caja del operador y moneda para la fecha actual.", 409);
  return cash;
}
export function openRemittanceCash(state: State, user: User, input: { operatorId: string; currency: Currency; openingAmount: number }, systemOperators: User[] = [], now = new Date()) {
  // Administration opens any cash box; a cashier with the permission opens only his own.
  if (user.role !== "admin") {
    if (input.operatorId !== user.id || !hasRemittancePermission(user, "remittances.cash.open"))
      fail("FORBIDDEN", "Solo puedes abrir tu propia caja de remesas.", 403);
  } else assertAdmin(user);
  operator(state, user, input.operatorId, systemOperators);
  assertCurrency(input.currency);
  integerMoney(input.openingAmount);
  const date = businessDate(now);
  const previous = state.remittances.cashSessions.filter((c) => c.operatorId === input.operatorId && c.currency === input.currency);
  if (previous.some((c) => c.date === date)) fail("CASH_EXISTS", "Ya existe una caja para ese operador, moneda y fecha.", 409);
  if (previous.some((c) => c.status === "open")) fail("PREVIOUS_CASH_OPEN", "Cierra la caja anterior antes de abrir otra.", 409);
  // Nonzero carry is fixed for every account; the existing permission applies only to a zero carry.
  const carry = remittanceOpeningCarry(state, input.operatorId, input.currency, date);
  if (carry && input.openingAmount !== carry.amount && (carry.amount !== 0 || !hasRemittancePermission(user, "remittances.cash.opening.edit")))
    fail("OPENING_FIXED", `El efectivo inicial de esta caja es el cierre del ${carry.date}. ${carry.amount !== 0 ? "Un cierre distinto de cero no se puede modificar." : "Para cambiar una apertura en cero se requiere el permiso correspondiente."}`, 409);
  const cash: CashSession = { id: randomUUID(), ...input, date, openedBy: user.id, openedAt: now.toISOString(), status: "open", ...(carry ? { carriedFrom: carry.cashId } : {}) };
  state.remittances.cashSessions.push(cash);
  addEvent(state, user, cash, "opened", cash.openingAmount, now);
  return cashView(state, user, cash);
}
export function closeRemittanceCash(state: State, user: User, id: string, countedAmount: number, now = new Date(), dischargedAmount = 0) {
  remittanceOperators(state, user);
  const cash = state.remittances.cashSessions.find((c) => c.id === id);
  if (!cash) return fail("CASH_NOT_FOUND", "Caja no encontrada.", 404);
  if (user.role !== "admin" && cash.operatorId !== user.id) fail("FORBIDDEN", "No puedes cerrar la caja de otro operador.", 403);
  if (cash.status !== "open") fail("CASH_CLOSED", "La caja ya está cerrada.", 409);
  integerMoney(countedAmount);
  if (countedAmount !== cashBalance(state, cash).expected) fail("CASH_UNBALANCED", "El contado debe coincidir exactamente con el saldo esperado.", 409);
  integerMoney(dischargedAmount);
  if (dischargedAmount > countedAmount) fail("DISCHARGE_TOO_HIGH", "No se puede descargar más de lo contado al cierre.", 409);
  cash.status = "closed"; cash.closedBy = user.id; cash.closedAt = now.toISOString(); cash.countedAmount = countedAmount;
  addEvent(state, user, cash, "closed", countedAmount, now);
  // What is taken from the operator at the close does not pass to his next opening.
  if (dischargedAmount > 0) addCashMovement(state, user, cash, "discharge", dischargedAmount, now);
  return cashView(state, user, cash);
}
function addCashMovement(state: State, user: User, cash: CashSession, type: CashMovement["type"], amount: number, now: Date, note?: string) {
  (state.remittances.cashMovements ??= []).push({ id: randomUUID(), type, cashSessionId: cash.id, operatorId: cash.operatorId, currency: cash.currency,
    amount, ...(note ? { note } : {}), actorId: user.id, createdAt: now.toISOString() });
}
/** Entrega adicional: money given to the open box of today after its opening (Mayo, 26-10-2026). */
export function addRemittanceCash(state: State, user: User, id: string, input: { amount: number; note?: string }, now = new Date()) {
  remittanceOperators(state, user);
  const cash = state.remittances.cashSessions.find((c) => c.id === id);
  if (!cash) return fail("CASH_NOT_FOUND", "Caja no encontrada.", 404);
  if (!canOpenCashOf(user, cash.operatorId)) fail("FORBIDDEN", "Solo puedes entregar efectivo a tu propia caja de remesas.", 403);
  if (cash.status !== "open") fail("CASH_CLOSED", "La caja ya está cerrada.", 409);
  if (cash.date !== businessDate(now)) fail("CASH_NOT_OPEN", "Solo se entrega efectivo a la caja abierta de hoy.", 409);
  integerMoney(input.amount, true);
  safeMoney(BigInt(cashBalance(state, cash).expected) + BigInt(input.amount));
  const note = input.note?.trim();
  addCashMovement(state, user, cash, "addition", input.amount, now, note || undefined);
  return cashView(state, user, cash);
}
/** Cash physically returned to the person in charge during the day, while the box remains open. */
export function withdrawRemittanceCash(state: State, user: User, id: string, input: { amount: number; note: string }, now = new Date()) {
  remittanceOperators(state, user);
  const cash = state.remittances.cashSessions.find((c) => c.id === id);
  if (!cash) return fail("CASH_NOT_FOUND", "Caja no encontrada.", 404);
  if (!hasRemittancePermission(user, "remittances.cash.close") || (user.role !== "admin" && cash.operatorId !== user.id))
    fail("FORBIDDEN", "No tienes permiso para retirar efectivo de esta caja.", 403);
  if (cash.status !== "open") fail("CASH_CLOSED", "La caja ya está cerrada.", 409);
  if (cash.date !== businessDate(now)) fail("CASH_NOT_OPEN", "Solo se retira efectivo de la caja abierta de hoy.", 409);
  integerMoney(input.amount, true);
  if (input.amount > cashBalance(state, cash).expected) fail("INSUFFICIENT_CASH", "El retiro no puede superar el efectivo esperado de la caja.", 409);
  const note = input.note?.trim();
  if (!note) fail("REASON_REQUIRED", "Indica a quién se entrega el dinero y el motivo del retiro.");
  addCashMovement(state, user, cash, "withdrawal", input.amount, now, note);
  return cashView(state, user, cash);
}
export function createRemittance(state: State, user: User, input: CreateRemittanceInput, systemOperators: User[] = [], now = new Date()) {
  const managerCommission = manualManagerCommission(input.managerCommission);
  const sendingUser = operator(state, user, input.sendingUserId ?? user.id, systemOperators);
  if (!hasRemittancePermission(sendingUser, "remittances.create")) fail("OPERATOR_FORBIDDEN", "El operador seleccionado no tiene permiso para registrar envíos.", 403);
  if (input.senderClientId === input.recipientClientId) fail("SAME_CLIENT", "Remitente y destinatario deben ser distintos.");
  for (const id of [input.senderClientId, input.recipientClientId]) {
    const client = state.clients.find((c) => c.id === id);
    if (!client) fail("CLIENT_NOT_FOUND", "Cliente no encontrado.", 404);
    if (client!.active === false) fail("CLIENT_INACTIVE", "No puedes registrar envíos con clientes inactivos.", 409);
  }
  if (!clientInRoute(state, sendingUser, input.senderClientId)) fail("FORBIDDEN", "El remitente no pertenece a la ruta del operador.", 403);
  if (input.quote.date !== businessDate(now)) fail("QUOTE_CHANGED", "La fecha cambió. Vuelve a cotizar antes de guardar.", 409);
  const policy = getCommissionPolicy(state);
  if ((input.quote.commissionPolicyRevision !== undefined && input.quote.commissionPolicyRevision !== policy.revision) ||
      (input.quote.managerCommissionBps !== undefined && input.quote.managerCommissionBps !== policy.managerCommissionBps) ||
      (input.quote.managerShareBps !== undefined && input.quote.managerShareBps !== policy.managerShareBps) ||
      (input.quote.receiveRounding !== undefined && input.quote.receiveRounding !== policy.receiveRounding) ||
      (input.quote.commissionPolicyRevision === undefined && policy.revision !== "default"))
    fail("QUOTE_CHANGED", "La política de comisiones cambió. Vuelve a cotizar antes de guardar.", 409);
  if (input.requestedReceiveAmount !== undefined && input.requestedTotalAmount !== undefined)
    fail("INVALID_AMOUNT_MODE", "Escribe lo que recibe la persona o el total que paga, no los dos.");
  const calculated = quoteRemittance(state, {
    amount: input.requestedReceiveAmount ?? input.requestedTotalAmount ?? input.amount,
    amountMode: input.requestedReceiveAmount !== undefined ? "destination" : input.requestedTotalAmount !== undefined ? "total" : "source", commissionBps: input.commissionBps,
    sourceCurrency: input.sourceCurrency, destinationCurrency: input.destinationCurrency, deliveryConceptId: input.deliveryConceptId,
    deliveryCommissionBps: input.deliveryCommissionBps,
  }, now);
  if (input.quote.creditCardCommissionBps !== undefined && input.quote.creditCardCommissionBps !== calculated.quote.creditCardCommissionBps)
    fail("QUOTE_CHANGED", "El recargo de tarjeta cambió. Vuelve a cotizar.", 409);
  // Freeze the percentage reviewed in the quote, whether entered for this send or taken from a catalog concept.
  if ((input.quote.deliveryConceptId !== undefined && input.quote.deliveryConceptId !== calculated.quote.deliveryConceptId) ||
      (input.quote.deliveryCommissionBps !== undefined && input.quote.deliveryCommissionBps !== calculated.quote.deliveryCommissionBps))
    fail("QUOTE_CHANGED", "La comisión de entrega cambió. Vuelve a calcular antes de guardar.", 409);
  if (input.quote.date !== calculated.quote.date || input.quote.sourceRate !== calculated.quote.sourceRate || input.quote.destinationRate !== calculated.quote.destinationRate ||
      input.quote.sourceRateChangeId !== calculated.quote.sourceRateChangeId || input.quote.destinationRateChangeId !== calculated.quote.destinationRateChangeId ||
      (input.quote.sourceRateDate !== undefined && input.quote.sourceRateDate !== calculated.quote.sourceRateDate) ||
      (input.quote.sourceRateKind !== undefined && input.quote.sourceRateKind !== calculated.quote.sourceRateKind) ||
      (input.quote.destinationRateKind !== undefined && input.quote.destinationRateKind !== calculated.quote.destinationRateKind) ||
      (input.quote.destinationRateDate !== undefined && input.quote.destinationRateDate !== calculated.quote.destinationRateDate))
    fail("QUOTE_CHANGED", "La fecha o la tasa cambió. Vuelve a cotizar antes de guardar.", 409);
  if (calculated.amount !== input.amount) fail("QUOTE_CHANGED", "El principal no coincide con el cálculo del importe de destino. Vuelve a cotizar.", 409);
  let received;
  try { received = paymentAmounts(calculated.totalAmount, input.payment, calculated.quote.creditCardCommissionBps ?? 0); }
  catch (error) { if (error instanceof PaymentValidationError) return fail(error.code, error.message); throw error; }
  const payment: RemittancePayment = { ...received, version: received.cardType ? 2 : 1, confirmedBy: user.id, confirmedAt: now.toISOString() };
  const cash = currentCash(state, sendingUser.id, input.sourceCurrency, now);
  assertCashMovement(state, cash, "sent", cashReceivedForTransfer(calculated.totalAmount, payment));
  const recipientContact = contactSnapshot(state, input.recipientClientId);
  const recipientPhone = (input.recipientPhone ?? "").trim();
  // Numbers are compared by their digits: the same phone written with other separators is not a new one.
  const phoneDigits = (value: string) => value.replace(/\D/g, "");
  if (recipientPhone && phoneDigits(recipientPhone) !== phoneDigits(recipientContact.phone)) {
    if (phoneDigits(recipientPhone) === phoneDigits(recipientContact.cellular)) {
      // It is the cellular of the record: it goes first in the copy and the other number stays second.
      recipientContact.cellular = recipientContact.phone;
    } else {
      // A new number: the previous phone moves to the cellular slot of the copy when that one is free.
      if (recipientContact.phone && !recipientContact.cellular) recipientContact.cellular = recipientContact.phone;
      // Only administration maintains client records: it completes an empty phone, never replaces one.
      const recipient = state.clients.find((row) => row.id === input.recipientClientId);
      if (user.role === "admin" && recipient && !recipient.phone) recipient.phone = recipientPhone;
    }
    recipientContact.phone = recipientPhone;
  }
  const sequence = state.remittances.transfers.reduce((max, t) => Math.max(max, t.sequence), 0) + 1;
  if (sequence > 99999999) fail("SEQUENCE_EXHAUSTED", "Se agotó la numeración de envíos.", 409);
  const transfer: Remittance = {
    id: randomUUID(), sequence, envioReference: `ENV${String(sequence).padStart(8, "0")}`,
    reciboReference: `REC${String(sequence).padStart(8, "0")}`, operatingCode: randomBytes(8).toString("hex").toUpperCase(),
    senderClientId: input.senderClientId, recipientClientId: input.recipientClientId,
    sendingUserId: sendingUser.id, registeredBy: user.id, ...calculated,
    commissionAllocation: { ...calculated.commissionAllocation, managerId: sendingUser.id, managerName: sendingUser.name },
    note: (input.note ?? "").trim(), status: "pending", createdAt: now.toISOString(),
    senderContact: contactSnapshot(state, input.senderClientId), recipientContact,
    payment, receiptIssuer: remittanceReceiptIssuer(state),
    ...(managerCommission === undefined ? {} : { managerCommission }),
  };
  state.remittances.transfers.push(transfer);
  addEvent(state, user, cash, "sent", cashReceivedForTransfer(transfer.totalAmount, payment), now, transfer.id);
  return transferView(state, user, transfer);
}
function contactSnapshot(state: State, id: string): RemittanceContact {
  const client = state.clients.find((row) => row.id === id)!;
  return { id: client.id, code: client.code, name: client.name, phone: client.phone ?? "",
    cellular: client.cellular ?? "", address: client.address ?? "", ...(client.identification ? { identification: client.identification } : {}) };
}
function pendingTransfer(state: State, user: User, id: string) {
  const transfer = state.remittances.transfers.find((t) => t.id === id);
  if (!transfer || (!canSeeOutgoing(state, user, transfer) && !canSeeReceipt(state, user, transfer)))
    return fail("TRANSFER_NOT_FOUND", "Envío no encontrado.", 404);
  if (transfer.status !== "pending") fail("TRANSFER_NOT_PENDING", "El envío ya está pagado o cancelado.", 409);
  return transfer;
}
export function payRemittance(state: State, user: User, id: string, now = new Date()) {
  remittanceOperators(state, user);
  const transfer = pendingTransfer(state, user, id);
  if (!canSeeReceipt(state, user, transfer)) fail("FORBIDDEN", "El destinatario no pertenece a tu ruta.", 403);
  const cash = currentCash(state, user.id, transfer.destinationCurrency, now);
  // What leaves the box is what the person receives: after the commission at the destination and the rounding.
  const payout = payoutOf(transfer);
  if (cashBalance(state, cash).expected < payout) fail("INSUFFICIENT_CASH", "La caja no tiene fondos suficientes para pagar el recibo.", 409);
  assertCashMovement(state, cash, "paid", payout);
  transfer.status = "paid"; transfer.paidAt = now.toISOString(); transfer.paidBy = user.id;
  addEvent(state, user, cash, "paid", payout, now, transfer.id);
  return transferView(state, user, transfer);
}
export function cancelRemittance(state: State, user: User, id: string, reason: string, now = new Date(), refundInput?: RemittanceRefundInput) {
  remittanceOperators(state, user);
  const transfer = pendingTransfer(state, user, id);
  if (user.role !== "admin" && transfer.sendingUserId !== user.id) fail("FORBIDDEN", "Solo el operador del envío o administración puede cancelarlo.", 403);
  if (!reason.trim() || reason.trim().length > 500) fail("REASON_REQUIRED", "Indica un motivo de cancelación de hasta 500 caracteres.");
  let refund: RemittanceRefund | undefined;
  if (transfer.payment && transfer.payment.method !== "cash") {
    if (!refundInput || refundInput.verified !== true || !isPaymentTextDraft(refundInput.reference) || !refundInput.reference.trim())
      fail("REFUND_NOT_VERIFIED", "Confirma la devolución por el banco o la terminal y escribe su referencia antes de anular este envío.");
    refund = { method: transfer.payment.method, reference: refundInput!.reference.trim(), confirmedBy: user.id, confirmedAt: now.toISOString() };
  } else if (refundInput !== undefined) fail("INVALID_PAYMENT", "La devolución de efectivo no requiere comprobante bancario.");
  const cash = currentCash(state, transfer.sendingUserId, transfer.sourceCurrency, now);
  const cashRefund = cashReceivedForTransfer(transfer.totalAmount, transfer.payment);
  if (cashBalance(state, cash).expected < cashRefund) fail("INSUFFICIENT_CASH", "La caja de origen no tiene fondos para devolver principal y comisión.", 409);
  assertCashMovement(state, cash, "cancelled", cashRefund);
  transfer.status = "cancelled"; transfer.cancelledAt = now.toISOString(); transfer.cancelledBy = user.id; transfer.cancelReason = reason.trim();
  if (refund) transfer.refund = refund;
  addEvent(state, user, cash, "cancelled", cashRefund, now, transfer.id, reason.trim(), refund);
  return transferView(state, user, transfer);
}
// Names of the operators that appear in what the account sees: its operations, its boxes and the rows of its
// reports, also of disabled accounts. A receipt, a box or a report shows a name, never an internal id. Only id
// and name: no role, access or route, and no operator the account does not already see.
function visibleOperatorNames(state: State, user: User, systemOperators: User[], transfers: Remittance[], cashSessions: CashSession[]) {
  const reports = hasRemittancePermission(user, "remittances.reports");
  const boxes = [...cashSessions, ...(reports ? state.remittances.cashSessions.filter((c) => readsAllOperations(user) || c.operatorId === user.id) : [])];
  const boxIds = new Set(boxes.map((cash) => cash.id));
  const ids = new Set([
    ...[...transfers, ...(reports ? state.remittances.transfers.filter((t) => canReportTransfer(state, user, t)) : [])]
      .flatMap((t) => [t.sendingUserId, t.registeredBy, t.paidBy, t.cancelledBy]),
    ...boxes.flatMap((cash) => [cash.operatorId, cash.openedBy, cash.closedBy]),
    ...(state.remittances.cashMovements ?? []).filter((movement) => boxIds.has(movement.cashSessionId)).map((movement) => movement.actorId),
  ]);
  const names = new Map<string, string>([...systemOperators, ...state.accounts, user].map((row) => [row.id, row.name]));
  return Object.fromEntries([...ids].flatMap((id) => id && names.has(id) ? [[id, names.get(id)!]] : []));
}
/** The routes a new client may be registered in by that account: all of them, or the ones of a collector. */
export function remittanceClientRoutes(state: State, user: User) {
  return state.routes.filter((route) => user.role !== "collector" || route.collectorId === user.collectorId).map(({ id, name }) => ({ id, name }));
}
export function remittanceSnapshot(state: State, user: User, systemOperators: User[] = [], now = new Date()) {
  const date = businessDate(now);
  const canViewRates = hasRemittancePermission(user, "remittances.rates.view");
  const effectiveRateIds = canViewRates ? undefined : new Set(currencies.map((currency) => latestRate(state, currency, date)?.id));
  const transfers = state.remittances.transfers.filter((t) => canSeeOutgoing(state, user, t) || canSeeReceipt(state, user, t));
  const cashSessions = hasRemittancePermission(user, "remittances.cash.view") ? state.remittances.cashSessions.filter((c) => readsAllOperations(user) || c.operatorId === user.id) : [];
  const operators = remittanceOperators(state, user, systemOperators);
  // Consultation only: just the clients of the visible operations, so rows saved before the frozen
  // contacts existed still show their names. Saved contacts are never rebuilt from the catalog.
  const referenced = new Set(transfers.flatMap((t) => [t.senderClientId, t.recipientClientId]));
  const catalog = hasRemittancePermission(user, "remittances.create") || hasRemittancePermission(user, "remittances.receipts") ? state.clients
    : hasRemittancePermission(user, "remittances.view") ? state.clients.filter((c) => referenced.has(c.id)) : [];
  return {
    businessDate: date, currencies, access: user.access ?? effectiveAccess(user.role),
    commissionPolicy: hasRemittancePermission(user, "remittances.commissions.view") ? getCommissionPolicy(state)
      : { revision: getCommissionPolicy(state).revision, transactionCommissionBps: getCommissionPolicy(state).transactionCommissionBps, deliveryCommissionBps: getCommissionPolicy(state).deliveryCommissionBps ?? 0, creditCardCommissionBps: getCommissionPolicy(state).creditCardCommissionBps ?? 0, receiveRounding: getCommissionPolicy(state).receiveRounding },
    // Legacy catalog remains available for compatibility; new sends use the central delivery percentage.
    deliveryConcepts: deliveryConcepts(state).map(({ updatedBy: _by, ...row }) => row),
    receiptFooterNote: typeof state.systemConfig?.receiptFooterNote === "string" ? state.systemConfig.receiptFooterNote : "",
    receiptIssuer: remittanceReceiptIssuer(state),
    clients: catalog.map((c) => ({ id: c.id, code: c.code, name: c.name, routeId: c.routeId, active: c.active !== false, preferredCurrency: c.preferredCurrency ?? "DOP",
      canSendFrom: clientInRoute(state, user, c.id), canReceive: clientInRoute(state, user, c.id) })),
    clientRoutes: hasRemittancePermission(user, "remittances.clients.create") ? remittanceClientRoutes(state, user) : [],
    operators: operators.map(({ access: _access, ...row }) => row),
    // Only these operators can register remittances, so only they are valid for «Operador del envío».
    // The others stay in `operators` because administration may still open their cash box to pay receipts.
    sendingOperatorIds: operators.filter((operator) => hasRemittancePermission(operator, "remittances.create")).map(({ id }) => id),
    operatorNames: visibleOperatorNames(state, user, systemOperators, transfers, cashSessions),
    rates: [latestRate(state, "DOP", date) ?? { id: `DOP-${date}`, currency: "DOP" as Currency, rate: "1.000000", date },
      ...state.remittances.rates.filter((r) => r.currency !== "DOP" && (canViewRates || effectiveRateIds?.has(r.id)))]
      .sort((a, b) => b.date.localeCompare(a.date) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || a.currency.localeCompare(b.currency))
      .map(({ updatedBy, ...row }) => ({ ...row, ...(user.role === "admin" && updatedBy ? { updatedBy } : {}) })),
    rateHistory: (user.role === "admin" || hasRoleExceptions(user)) && hasRemittancePermission(user, "remittances.rates.view") ? [...(state.remittances.rateHistory ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.date.localeCompare(a.date) || b.id.localeCompare(a.id)) : [],
    transfers: transfers.map((t) => transferView(state, user, t)),
    cashSessions: cashSessions.map((c) => cashView(state, user, c)),
  };
}
export function remittanceReports(state: State, user: User, input: { from: string; to: string; grouping: "range" | "day" }) {
  if (input.from > input.to) fail("INVALID_DATE_RANGE", "La fecha inicial no puede superar la final.", 400);
  const within = (timestamp: string) => { const date = businessDate(new Date(timestamp)); return date >= input.from && date <= input.to; };
  const groupDate = (timestamp: string) => input.grouping === "day" ? businessDate(new Date(timestamp)) : `${input.from}/${input.to}`;
  const visible = state.remittances.transfers.filter((t) => canReportTransfer(state, user, t));
  type AmountRow = { date: string; sourceCurrency: Currency; destinationCurrency: Currency; count: number; pendingCount: number; paidCount: number; cancelledCount: number; amount: number; commissionAmount: number; cardSurchargeAmount?: number; totalAmount: number; receiveAmount: number };
  const amounts = new Map<string, AmountRow>();
  type CommissionTotal = { date: string; currency: Currency; count: number; commissionAmount: number; cancelledCount: number; cancelledCommissionAmount: number };
  const commissionTotals = new Map<string, CommissionTotal>();
  const commissionDetails: Array<Pick<Remittance, "id" | "envioReference" | "createdAt" | "sendingUserId" | "senderClientId" | "recipientClientId" | "sourceCurrency" | "destinationCurrency" | "amount" | "commissionBps" | "commissionAmount" | "status">> = [];
  type ManagerCommissionTotal = ManagerCommission & { date: string; count: number; cancelledCount: number; cancelledAmount: number };
  const managerCommissionTotals = new Map<string, ManagerCommissionTotal>();
  const managerCommissionDetails: Array<ManagerCommission & Pick<Remittance, "id" | "envioReference" | "createdAt" | "status">> = [];
  type AllocationTotal = { date: string; currency: Currency; managerId: string; managerName: string; count: number; cancelledCount: number;
    transactionAmount: number; companyAmount: number; managerAmount: number; cancelledTransactionAmount: number; cancelledCompanyAmount: number; cancelledManagerAmount: number };
  const allocationTotals = new Map<string, AllocationTotal>();
  const allocationDetails: Array<CommissionAllocation & Pick<Remittance, "id" | "envioReference" | "createdAt" | "status">> = [];
  const delivered = new Map<string, { date: string; currency: Currency; count: number; amount: number }>();
  const deliveryTimes: { id: string; envioReference: string; createdAt: string; paidAt: string; elapsedSeconds: number }[] = [];
  // What the company earns with the exchange (meeting of 29-10-2026), in pesos. Sends from before have no calculation.
  type GainDetail = Pick<Remittance, "id" | "envioReference" | "createdAt" | "sourceCurrency" | "destinationCurrency" | "amount" | "receiveAmount" | "status"> & Omit<ExchangeGain, "currency">;
  const gainDetails: GainDetail[] = [];
  const gainTotals = new Map<string, { date: string; sourceCurrency: Currency; destinationCurrency: Currency; count: number; sourceAmount: number; destinationAmount: number; totalAmount: number; cancelledCount: number; cancelledTotalAmount: number }>();
  let gainLegacyCount = 0;
  for (const transfer of visible) {
    if (within(transfer.createdAt)) {
      const date = groupDate(transfer.createdAt), key = `${date}:${transfer.sourceCurrency}:${transfer.destinationCurrency}`;
      const row = amounts.get(key) ?? { date, sourceCurrency: transfer.sourceCurrency, destinationCurrency: transfer.destinationCurrency, count: 0, pendingCount: 0, paidCount: 0, cancelledCount: 0, amount: 0, commissionAmount: 0, totalAmount: 0, receiveAmount: 0 };
      row.count++; row[`${transfer.status}Count`]++;
      if (transfer.status !== "cancelled") {
        for (const field of ["amount", "commissionAmount"] as const) row[field] = safeMoney(BigInt(row[field]) + BigInt(transfer[field]));
        row.totalAmount = safeMoney(BigInt(row.totalAmount) + BigInt(totalPaidForTransfer(transfer)));
        if (transfer.payment?.cardSurchargeAmount) row.cardSurchargeAmount = safeMoney(BigInt(row.cardSurchargeAmount ?? 0) + BigInt(transfer.payment.cardSurchargeAmount));
        // «A entregar» is what the person receives.
        row.receiveAmount = safeMoney(BigInt(row.receiveAmount) + BigInt(payoutOf(transfer)));
      }
      amounts.set(key, row);
      const gain = transfer.calculation?.exchangeGain;
      if (!gain) gainLegacyCount++;
      else {
        const { currency: _dop, ...legs } = gain;
        gainDetails.push({ id: transfer.id, envioReference: transfer.envioReference, createdAt: transfer.createdAt, sourceCurrency: transfer.sourceCurrency,
          destinationCurrency: transfer.destinationCurrency, amount: transfer.amount, receiveAmount: transfer.receiveAmount, status: transfer.status, ...legs });
        const total = gainTotals.get(key) ?? { date, sourceCurrency: transfer.sourceCurrency, destinationCurrency: transfer.destinationCurrency, count: 0, sourceAmount: 0, destinationAmount: 0, totalAmount: 0, cancelledCount: 0, cancelledTotalAmount: 0 };
        if (transfer.status === "cancelled") { total.cancelledCount++; total.cancelledTotalAmount = safeSigned(BigInt(total.cancelledTotalAmount) + BigInt(gain.totalAmount)); }
        else {
          total.count++;
          for (const field of ["sourceAmount", "destinationAmount", "totalAmount"] as const) total[field] = safeSigned(BigInt(total[field]) + BigInt(gain[field]));
        }
        gainTotals.set(key, total);
      }
      commissionDetails.push({ id: transfer.id, envioReference: transfer.envioReference, createdAt: transfer.createdAt,
        sendingUserId: transfer.sendingUserId, senderClientId: transfer.senderClientId, recipientClientId: transfer.recipientClientId,
        sourceCurrency: transfer.sourceCurrency, destinationCurrency: transfer.destinationCurrency, amount: transfer.amount,
        commissionBps: transfer.commissionBps, commissionAmount: transfer.commissionAmount, status: transfer.status });
      const commissionKey = `${date}:${transfer.sourceCurrency}`;
      const commission = commissionTotals.get(commissionKey) ?? { date, currency: transfer.sourceCurrency, count: 0, commissionAmount: 0, cancelledCount: 0, cancelledCommissionAmount: 0 };
      if (transfer.status === "cancelled") {
        commission.cancelledCount++;
        commission.cancelledCommissionAmount = safeMoney(BigInt(commission.cancelledCommissionAmount) + BigInt(transfer.commissionAmount));
      } else {
        commission.count++;
        commission.commissionAmount = safeMoney(BigInt(commission.commissionAmount) + BigInt(transfer.commissionAmount));
      }
      commissionTotals.set(commissionKey, commission);
      const allocation = transfer.commissionAllocation;
      if (allocation?.managerId && allocation.managerName) {
        allocationDetails.push({ ...allocation, id: transfer.id, envioReference: transfer.envioReference, createdAt: transfer.createdAt, status: transfer.status });
        const key = JSON.stringify([date, allocation.currency, allocation.managerId]);
        const total = allocationTotals.get(key) ?? { date, currency: allocation.currency, managerId: allocation.managerId, managerName: allocation.managerName,
          count: 0, cancelledCount: 0, transactionAmount: 0, companyAmount: 0, managerAmount: 0, cancelledTransactionAmount: 0, cancelledCompanyAmount: 0, cancelledManagerAmount: 0 };
        if (transfer.status === "cancelled") {
          total.cancelledCount++;
          total.cancelledTransactionAmount = safeMoney(BigInt(total.cancelledTransactionAmount) + BigInt(allocation.transactionAmount));
          total.cancelledCompanyAmount = safeMoney(BigInt(total.cancelledCompanyAmount) + BigInt(allocation.companyAmount));
          total.cancelledManagerAmount = safeMoney(BigInt(total.cancelledManagerAmount) + BigInt(allocation.managerAmount));
        } else {
          total.count++;
          for (const field of ["transactionAmount", "companyAmount", "managerAmount"] as const) total[field] = safeMoney(BigInt(total[field]) + BigInt(allocation[field]));
        }
        allocationTotals.set(key, total);
      }
      if (transfer.managerCommission) {
        const manual = transfer.managerCommission;
        managerCommissionDetails.push({ id: transfer.id, envioReference: transfer.envioReference,
          createdAt: transfer.createdAt, status: transfer.status, ...manual });
        // A literal manually entered name is a reporting label, never a user/role lookup.
        const managerKey = JSON.stringify([date, manual.managerName, manual.currency]);
        const manager = managerCommissionTotals.get(managerKey) ?? { date, managerName: manual.managerName,
          currency: manual.currency, count: 0, amount: 0, cancelledCount: 0, cancelledAmount: 0 };
        if (transfer.status === "cancelled") {
          manager.cancelledCount++;
          manager.cancelledAmount = safeMoney(BigInt(manager.cancelledAmount) + BigInt(manual.amount));
        } else {
          manager.count++;
          manager.amount = safeMoney(BigInt(manager.amount) + BigInt(manual.amount));
        }
        managerCommissionTotals.set(managerKey, manager);
      }
    }
    if (transfer.status === "paid" && transfer.paidAt && within(transfer.paidAt)) {
      deliveryTimes.push({ id: transfer.id, envioReference: transfer.envioReference, createdAt: transfer.createdAt, paidAt: transfer.paidAt, elapsedSeconds: Math.max(0, Math.floor((Date.parse(transfer.paidAt) - Date.parse(transfer.createdAt)) / 1000)) });
      const date = groupDate(transfer.paidAt), key = `${date}:${transfer.destinationCurrency}`;
      const row = delivered.get(key) ?? { date, currency: transfer.destinationCurrency, count: 0, amount: 0 };
      row.count++; row.amount = safeMoney(BigInt(row.amount) + BigInt(payoutOf(transfer))); delivered.set(key, row);
    }
  }
  const timeGroups = new Map<string, { date: string; count: number; minSeconds: number; maxSeconds: number; totalSeconds: bigint }>();
  for (const row of deliveryTimes) {
    const date = groupDate(row.paidAt);
    const group = timeGroups.get(date) ?? { date, count: 0, minSeconds: row.elapsedSeconds, maxSeconds: row.elapsedSeconds, totalSeconds: 0n };
    group.count++; group.minSeconds = Math.min(group.minSeconds, row.elapsedSeconds); group.maxSeconds = Math.max(group.maxSeconds, row.elapsedSeconds);
    group.totalSeconds += BigInt(row.elapsedSeconds); timeGroups.set(date, group);
  }
  const deliveryTimeSummary = [...timeGroups.values()].map(({ totalSeconds, ...row }) => ({ ...row, averageSeconds: safeMoney(totalSeconds) / row.count }));
  const cash = state.remittances.cashSessions.filter((c) => c.date >= input.from && c.date <= input.to && (readsAllOperations(user) || c.operatorId === user.id))
    .sort((a, b) => a.date.localeCompare(b.date) || a.openedAt.localeCompare(b.openedAt)).map((c) => cashView(state, user, c));
  type CashSummary = { operatorId: string; currency: Currency; date: string; sessionCount: number; sentTotal: number; cancelRefund: number; paid: number; firstOpening: number; lastExpected: number; added: number; withdrawn: number; discharged: number; lastCarry: number };
  const cashGroups = new Map<string, CashSummary>();
  for (const row of cash) {
    const date = input.grouping === "day" ? row.date : `${input.from}/${input.to}`;
    const key = `${row.operatorId}:${row.currency}:${date}`;
    const group = cashGroups.get(key) ?? { operatorId: row.operatorId, currency: row.currency, date, sessionCount: 0, sentTotal: 0, cancelRefund: 0, paid: 0, firstOpening: row.openingAmount, lastExpected: row.expected, added: 0, withdrawn: 0, discharged: 0, lastCarry: row.carry ?? row.expected };
    group.sessionCount++; group.lastExpected = row.expected; group.lastCarry = row.carry ?? row.expected;
    for (const field of ["sentTotal", "cancelRefund", "paid", "added", "withdrawn", "discharged"] as const) group[field] = safeMoney(BigInt(group[field]) + BigInt(row[field]));
    cashGroups.set(key, group);
  }
  const viewCommissions = hasRemittancePermission(user, "remittances.commissions.view");
  return { ...input, amounts: [...amounts.values()], commissions: { details: commissionDetails, totals: [...commissionTotals.values()] },
    commissionAllocations: { details: viewCommissions ? allocationDetails : [], totals: viewCommissions ? [...allocationTotals.values()] : [] },
    managerCommissions: { details: viewCommissions ? managerCommissionDetails : [], totals: viewCommissions ? [...managerCommissionTotals.values()] : [] },
    exchangeGains: { details: viewCommissions ? gainDetails : [], totals: viewCommissions ? [...gainTotals.values()] : [], legacyCount: viewCommissions ? gainLegacyCount : 0 },
    deliveryTimes, deliveryTimeSummary, delivered: [...delivered.values()], cash, cashSummary: [...cashGroups.values()] };
}
