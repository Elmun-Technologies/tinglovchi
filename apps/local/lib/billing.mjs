// To'lovlar: Payme (Merchant API, JSON-RPC) va Click (SHOP API, prepare/complete).
// Haqiqiy merchant ma'lumotlari env orqali beriladi; berilmasa, to'lov o'chirilgan (UI aloqani ko'rsatadi).
// Buyurtmalar DATA_DIR/tolovlar.json da saqlanadi (fayl 0600).
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { priceOf } from './plans.mjs';

const PAYME_TIMEOUT_MS = 12 * 3600_000; // Payme: 12 soatda bajarilmagan tranzaksiya bekor qilinadi

export function billingConfig(env = process.env) {
  const payme =
    env.PAYME_MERCHANT_ID && env.PAYME_KEY
      ? {
          merchantId: env.PAYME_MERCHANT_ID.trim(),
          key: env.PAYME_KEY.trim(),
          checkoutUrl:
            env.PAYME_TEST === '1'
              ? 'https://checkout.test.paycom.uz'
              : 'https://checkout.paycom.uz',
        }
      : null;
  const click =
    env.CLICK_SERVICE_ID && env.CLICK_MERCHANT_ID && env.CLICK_SECRET_KEY
      ? {
          serviceId: env.CLICK_SERVICE_ID.trim(),
          merchantId: env.CLICK_MERCHANT_ID.trim(),
          secretKey: env.CLICK_SECRET_KEY.trim(),
        }
      : null;
  return { payme, click };
}

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const msg = (uz, ru, en) => ({ uz, ru, en });

export function createBilling({ dataDir, users, pricing, config, publicUrl, onPaid = () => {} }) {
  const file = path.join(dataDir, 'tolovlar.json');
  let db = { orders: [] };
  try {
    db = JSON.parse(fs.readFileSync(file, 'utf8'));
    db.orders ||= [];
  } catch {
    db = { orders: [] };
  }
  let chain = Promise.resolve();
  const save = () => {
    chain = chain
      .catch(() => {})
      .then(async () => {
        const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        await fsp.writeFile(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
        await fsp.rename(tmp, file);
      });
    return chain;
  };
  const findOrder = (id) => db.orders.find((o) => o.id === String(id));
  const publicOrder = (o) => ({
    id: o.id,
    item: o.item,
    qty: o.qty,
    title: o.title,
    amount: o.amount,
    status: o.status,
    provider: o.provider || null,
    createdAt: o.createdAt,
    paidAt: o.paidAt || null,
  });

  // Avval xarid beriladi, keyin buyurtma «to'langan» deb belgilanadi: berib bo'lmasa (masalan, hisob
  // o'chirilgan) xato qaytadi va to'lov tizimi qayta urinadi — pul olinib, xarid berilmay qolmaydi.
  async function fulfill(order, provider) {
    if (order.status === 'paid') return;
    await users.applyPurchase(order.username, { item: order.item, qty: order.qty });
    order.status = 'paid';
    order.provider = provider;
    order.paidAt = new Date().toISOString();
    await save();
    onPaid(order);
  }

  // ------------------------------------------------------------------ Payme
  const paymeError = (id, code, message, data) => ({
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data ? { data } : {}) },
  });
  const paymeTx = (o) => o.payme;
  const findPaymeTx = (txId) => db.orders.find((o) => o.payme && o.payme.id === String(txId));

  function paymeCheckAccount(id, params) {
    const order = findOrder(params?.account?.order_id);
    if (!order)
      return {
        error: paymeError(
          id,
          -31050,
          msg('Buyurtma topilmadi', 'Заказ не найден', 'Order not found'),
          'order_id',
        ),
      };
    if (order.status === 'paid' || order.status === 'cancelled')
      return {
        error: paymeError(
          id,
          -31051,
          msg('Buyurtma yopilgan', 'Заказ закрыт', 'Order is closed'),
          'order_id',
        ),
      };
    if (Number(params.amount) !== order.amount * 100)
      return {
        error: paymeError(id, -31001, msg('Summa noto‘g‘ri', 'Неверная сумма', 'Wrong amount')),
      };
    return { order };
  }

  async function payme(headers, body) {
    const id = body?.id ?? null;
    const cfg = config.payme;
    const authHeader = String(headers.authorization || '');
    const expected = cfg ? `Basic ${Buffer.from(`Paycom:${cfg.key}`).toString('base64')}` : null;
    if (!cfg || !safeEqual(authHeader, expected))
      return paymeError(
        id,
        -32504,
        msg('Ruxsat yo‘q', 'Недостаточно привилегий', 'Insufficient privileges'),
      );
    const p = body?.params || {};
    const now = Date.now();
    switch (body?.method) {
      case 'CheckPerformTransaction': {
        const { error } = paymeCheckAccount(id, p);
        return error || { jsonrpc: '2.0', id, result: { allow: true } };
      }
      case 'CreateTransaction': {
        const existing = findPaymeTx(p.id);
        if (existing) {
          const tx = paymeTx(existing);
          if (tx.state !== 1)
            return paymeError(
              id,
              -31008,
              msg('Amalni bajarib bo‘lmaydi', 'Невозможно выполнить операцию', 'Cannot perform'),
            );
          if (now - tx.time > PAYME_TIMEOUT_MS) {
            Object.assign(tx, { state: -1, reason: 4, cancel_time: now });
            await save();
            return paymeError(
              id,
              -31008,
              msg('Tranzaksiya muddati o‘tgan', 'Транзакция просрочена', 'Transaction expired'),
            );
          }
          return {
            jsonrpc: '2.0',
            id,
            result: { create_time: tx.create_time, transaction: existing.id, state: tx.state },
          };
        }
        const { order, error } = paymeCheckAccount(id, p);
        if (error) return error;
        if (order.payme && order.payme.state === 1)
          return paymeError(
            id,
            -31099,
            msg(
              'Buyurtma boshqa to‘lovda kutilmoqda',
              'Заказ ожидает другой оплаты',
              'Order is pending another payment',
            ),
            'order_id',
          );
        order.payme = {
          id: String(p.id),
          time: Number(p.time) || now,
          create_time: now,
          perform_time: 0,
          cancel_time: 0,
          state: 1,
          reason: null,
        };
        order.provider = 'payme';
        await save();
        return {
          jsonrpc: '2.0',
          id,
          result: { create_time: now, transaction: order.id, state: 1 },
        };
      }
      case 'PerformTransaction': {
        const order = findPaymeTx(p.id);
        if (!order)
          return paymeError(
            id,
            -31003,
            msg('Tranzaksiya topilmadi', 'Транзакция не найдена', 'Transaction not found'),
          );
        const tx = paymeTx(order);
        if (tx.state === 2)
          return {
            jsonrpc: '2.0',
            id,
            result: { transaction: order.id, perform_time: tx.perform_time, state: 2 },
          };
        if (tx.state !== 1)
          return paymeError(
            id,
            -31008,
            msg('Amalni bajarib bo‘lmaydi', 'Невозможно выполнить операцию', 'Cannot perform'),
          );
        if (now - tx.time > PAYME_TIMEOUT_MS) {
          Object.assign(tx, { state: -1, reason: 4, cancel_time: now });
          await save();
          return paymeError(
            id,
            -31008,
            msg('Tranzaksiya muddati o‘tgan', 'Транзакция просрочена', 'Transaction expired'),
          );
        }
        await fulfill(order, 'payme');
        Object.assign(tx, { state: 2, perform_time: now });
        await save();
        return {
          jsonrpc: '2.0',
          id,
          result: { transaction: order.id, perform_time: now, state: 2 },
        };
      }
      case 'CancelTransaction': {
        const order = findPaymeTx(p.id);
        if (!order)
          return paymeError(
            id,
            -31003,
            msg('Tranzaksiya topilmadi', 'Транзакция не найдена', 'Transaction not found'),
          );
        const tx = paymeTx(order);
        if (tx.state === 1) {
          Object.assign(tx, { state: -1, reason: Number(p.reason) || null, cancel_time: now });
          await save();
        } else if (tx.state === 2) {
          // Xizmat (tarif yoki soat) allaqachon berilgan — qaytarish faqat qo'lda, administrator orqali.
          return paymeError(
            id,
            -31007,
            msg(
              'Xizmat ko‘rsatilgan, bekor qilib bo‘lmaydi',
              'Услуга оказана, отмена невозможна',
              'Service delivered, cannot cancel',
            ),
          );
        }
        return {
          jsonrpc: '2.0',
          id,
          result: { transaction: order.id, cancel_time: tx.cancel_time, state: tx.state },
        };
      }
      case 'CheckTransaction': {
        const order = findPaymeTx(p.id);
        if (!order)
          return paymeError(
            id,
            -31003,
            msg('Tranzaksiya topilmadi', 'Транзакция не найдена', 'Transaction not found'),
          );
        const tx = paymeTx(order);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            create_time: tx.create_time,
            perform_time: tx.perform_time,
            cancel_time: tx.cancel_time,
            transaction: order.id,
            state: tx.state,
            reason: tx.reason,
          },
        };
      }
      case 'GetStatement': {
        const from = Number(p.from) || 0;
        const to = Number(p.to) || now;
        const transactions = db.orders
          .filter((o) => o.payme && o.payme.time >= from && o.payme.time <= to)
          .map((o) => ({
            id: o.payme.id,
            time: o.payme.time,
            amount: o.amount * 100,
            account: { order_id: o.id },
            create_time: o.payme.create_time,
            perform_time: o.payme.perform_time,
            cancel_time: o.payme.cancel_time,
            transaction: o.id,
            state: o.payme.state,
            reason: o.payme.reason,
          }));
        return { jsonrpc: '2.0', id, result: { transactions } };
      }
      default:
        return paymeError(
          id,
          -32601,
          msg('Metod topilmadi', 'Метод не найден', 'Method not found'),
        );
    }
  }

  // ------------------------------------------------------------------ Click
  const clickReply = (p, error, note, extra = {}) => ({
    click_trans_id: p.click_trans_id,
    merchant_trans_id: p.merchant_trans_id,
    ...extra,
    error,
    error_note: note,
  });

  async function click(action, p) {
    const cfg = config.click;
    if (!cfg) return clickReply(p, -8, 'Click sozlanmagan');
    const prepareId = action === 1 ? String(p.merchant_prepare_id ?? '') : '';
    const sign = md5(
      `${p.click_trans_id}${p.service_id}${cfg.secretKey}${p.merchant_trans_id}${prepareId}${p.amount}${p.action}${p.sign_time}`,
    );
    if (!safeEqual(sign, String(p.sign_string || '').toLowerCase()))
      return clickReply(p, -1, 'SIGN CHECK FAILED');
    if (String(p.service_id) !== cfg.serviceId) return clickReply(p, -1, 'SIGN CHECK FAILED');
    if (Number(p.action) !== action) return clickReply(p, -3, 'Action not found');
    const order = findOrder(p.merchant_trans_id);
    if (!order) return clickReply(p, -5, 'Order not found');
    if (Math.abs(Number(p.amount) - order.amount) > 0.01)
      return clickReply(p, -2, 'Incorrect amount');
    if (order.status === 'paid') return clickReply(p, -4, 'Already paid');
    if (order.status === 'cancelled') return clickReply(p, -9, 'Transaction cancelled');

    if (action === 0) {
      order.click = {
        transId: String(p.click_trans_id),
        prepareId: order.click?.prepareId || Date.now(),
      };
      order.provider = 'click';
      await save();
      return clickReply(p, 0, 'Success', { merchant_prepare_id: order.click.prepareId });
    }
    if (
      !order.click ||
      String(order.click.prepareId) !== prepareId ||
      order.click.transId !== String(p.click_trans_id)
    )
      return clickReply(p, -6, 'Transaction does not exist');
    if (Number(p.error) < 0) {
      // Click to'lov o'tmaganini aytdi — buyurtmani yopamiz, mijoz yangisini ochadi.
      order.status = 'cancelled';
      await save();
      return clickReply(p, -9, 'Transaction cancelled');
    }
    await fulfill(order, 'click');
    return clickReply(p, 0, 'Success', { merchant_confirm_id: order.click.prepareId });
  }

  // ------------------------------------------------------------------ Buyurtma va to'lov havolasi
  const enabled = () => Boolean(config.payme || config.click);

  return {
    enabled,
    providers: () => ({ payme: Boolean(config.payme), click: Boolean(config.click) }),

    async createOrder(username, { item, qty = 1, provider }) {
      if (!['payme', 'click'].includes(provider) || !config[provider])
        throw Object.assign(new Error('Bu to‘lov usuli yoqilmagan'), { status: 400 });
      const price = priceOf(pricing, item, qty);
      if (!price) throw Object.assign(new Error('Noto‘g‘ri tarif yoki miqdor'), { status: 400 });
      // Raqamli id: Payme/Click kabinetida qidirish oson.
      const id = String(Date.now()) + String(crypto.randomInt(100, 999));
      const order = {
        id,
        username,
        ...price,
        status: 'pending',
        provider,
        createdAt: new Date().toISOString(),
      };
      db.orders.push(order);
      await save();
      return { order: publicOrder(order), url: this.checkoutUrl(order, provider) };
    },

    checkoutUrl(order, provider) {
      const back = `${publicUrl}/?tolov=${order.id}`;
      if (provider === 'payme') {
        const params = `m=${config.payme.merchantId};ac.order_id=${order.id};a=${order.amount * 100};c=${back}`;
        return `${config.payme.checkoutUrl}/${Buffer.from(params).toString('base64')}`;
      }
      const q = new URLSearchParams({
        service_id: config.click.serviceId,
        merchant_id: config.click.merchantId,
        amount: String(order.amount),
        transaction_param: order.id,
        return_url: back,
      });
      return `https://my.click.uz/services/pay?${q}`;
    },

    ordersOf(username) {
      return db.orders
        .filter((o) => o.username === username)
        .map(publicOrder)
        .reverse();
    },

    payme,
    click,
  };
}
