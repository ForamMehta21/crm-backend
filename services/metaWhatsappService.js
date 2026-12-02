const axios = require('axios');

/**
 * WhatsApp Cloud API calls for one business.
 * `wa` = the business's WhatsApp settings from services/tenantConfig.js:
 *   { accessToken, phoneNumberId, businessAccountId, apiVersion }
 */
const metaApi = (wa) => {
  const api = axios.create({
    baseURL: `https://graph.facebook.com/${wa.apiVersion || 'v18.0'}`,
    headers: {
      Authorization: `Bearer ${wa.accessToken}`,
      'Content-Type': 'application/json'
    }
  });

  api.interceptors.request.use((config) => {
    console.log(`[META API] ${config.method.toUpperCase()} ${config.url}`);
    return config;
  });

  api.interceptors.response.use(
    (response) => {
      console.log(`[META API] Response ${response.status}:`, JSON.stringify(response.data).slice(0, 200));
      return response;
    },
    (error) => {
      console.error(`[META API] Error:`, error.response?.data || error.message);
      throw error;
    }
  );
  return api;
};

const notConfigured = (wa, needed) => {
  const missing = needed.filter((k) => !wa || !wa[k]);
  return missing.length ? `WhatsApp is not configured for this business (missing ${missing.join(', ')})` : null;
};

const sendTemplateMessage = async (wa, phone, templateName, language, components) => {
  const problem = notConfigured(wa, ['accessToken', 'phoneNumberId']);
  if (problem) return { success: false, error: problem, errorCode: null };

  try {
    const payload = {
      messaging_product: 'whatsapp',
      to: phone,
      type: 'template',
      template: {
        name: templateName,
        language: { code: language },
        components: components || []
      }
    };

    const response = await metaApi(wa).post(`/${wa.phoneNumberId}/messages`, payload);
    return {
      success: true,
      messageId: response.data.messages?.[0]?.id || null,
      data: response.data
    };
  } catch (error) {
    return {
      success: false,
      error: error.response?.data?.error?.message || error.message,
      errorCode: error.response?.data?.error?.code || null
    };
  }
};

const getTemplates = async (wa) => {
  const problem = notConfigured(wa, ['accessToken', 'businessAccountId']);
  if (problem) return { success: false, error: problem };

  try {
    const response = await metaApi(wa).get(`/${wa.businessAccountId}/message_templates`, {
      params: { limit: 100 }
    });
    return {
      success: true,
      templates: response.data.data || []
    };
  } catch (error) {
    return {
      success: false,
      error: error.response?.data?.error?.message || error.message
    };
  }
};

module.exports = {
  sendTemplateMessage,
  getTemplates
};
