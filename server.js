const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
require('dotenv').config();

const app = express();
app.use(express.json());

const transactionsDB = new Map();

async function getAccessToken() {
  const authHeader = Buffer.from(
    `${process.env.CLIENT_ID}:${process.env.CLIENT_SECRET}`
  ).toString('base64');

  try {
    const response = await axios.post(
      `${process.env.PAYMENT_GATEWAY_URL}/oauth/v2/token`,
      'grant_type=client_credentials',
      {
        headers: {
          'Authorization': `Basic ${authHeader}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }
    );
    return response.data.access_token;
  } catch (error) {
    console.error('Erreur token OAuth:', error.response?.data || error.message);
    throw new Error('Échec d\'authentification.');
  }
}

app.post('/api/v1/payments/initiate', async (req, res) => {
  const { phone, amount, referenceId, companyName } = req.body;

  if (!phone || !amount || !referenceId) {
    return res.status(400).json({ error: 'Numéro, montant et référence requis.' });
  }

  const formattedPhone = phone.startsWith('224') ? phone : `224${phone.replace('+', '')}`;

  try {
    const token = await getAccessToken();

    const paymentPayload = {
      amount: Math.round(amount),
      currency: 'GNF',
      subscriber_number: formattedPhone,
      reference_id: referenceId,
      description: `Facture Waradou B2B - ${companyName || 'Client'}`,
      callback_url: 'https://api.waradou.gn/api/v1/payments/webhook'
    };

    const response = await axios.post(
      `${process.env.PAYMENT_GATEWAY_URL}/merchant/v1/payments`,
      paymentPayload,
      {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      }
    );

    transactionsDB.set(referenceId, {
      referenceId,
      phone: formattedPhone,
      amount,
      status: 'PENDING',
      createdAt: new Date(),
    });

    return res.status(200).json({
      success: true,
      message: 'Demande PUSH USSD envoyée au client.',
      transactionId: response.data.transaction_id || referenceId,
      status: 'PENDING',
    });

  } catch (error) {
    return res.status(500).json({ success: false, error: error.response ? error.response.data : error.message });
  }
});

app.post('/api/v1/payments/webhook', (req, res) => {
  const signature = req.headers['x-signature'];
  const payload = JSON.stringify(req.body);

  if (process.env.WEBHOOK_SECRET && signature) {
    const expectedSignature = crypto
      .createHmac('sha256', process.env.WEBHOOK_SECRET)
      .update(payload)
      .digest('hex');

    if (signature !== expectedSignature) {
      return res.status(401).json({ error: 'Signature invalide.' });
    }
  }

  const { reference_id, status, operator_transaction_id } = req.body;

  if (transactionsDB.has(reference_id)) {
    const transaction = transactionsDB.get(reference_id);
    transaction.status = status;
    transaction.operatorTransactionId = operator_transaction_id;
    transaction.updatedAt = new Date();
    transactionsDB.set(reference_id, transaction);
  }

  return res.status(200).json({ received: true });
});

app.get('/api/v1/payments/status/:referenceId', (req, res) => {
  const { referenceId } = req.params;
  if (!transactionsDB.has(referenceId)) {
    return res.status(404).json({ error: 'Transaction introuvable.' });
  }
  return res.status(200).json(transactionsDB.get(referenceId));
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`[WARADOU B2B] Serveur prêt sur le port ${PORT}`);
});
