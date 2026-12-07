import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI, Type } from '@google/genai';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

function createGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '8mb' }));

  app.get('/api/health', (_req, res) => {
    const hasKey = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    res.json({ ok: true, aiConfigured: hasKey });
  });

  app.post('/api/ai/generate', async (req, res) => {
    try {
      const { prompt, systemInstruction, language } = req.body ?? {};

      if (typeof prompt !== 'string' || !prompt.trim()) {
        res.status(400).json({ error: 'Please provide a valid prompt string.' });
        return;
      }

      if (prompt.length > 6000) {
        res.status(400).json({ error: 'Prompt exceeds maximum allowed length.' });
        return;
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error:
            'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }

      const targetLang =
        language === 'Kannada' || language === 'Hindi' || language === 'English'
          ? language
          : 'English';

      const langDirective =
        targetLang === 'Kannada'
          ? ' Respond strictly in natural Kannada (ಕನ್ನಡ script).'
          : targetLang === 'Hindi'
            ? ' Respond strictly in natural Hindi (Devanagari script हिन्दी).'
            : '';

      const defaultSystemInstruction =
        'You are MarketMate AI – FoodLink Edition, a practical marketing assistant for small wholesale food distributors in Bidar, Karnataka supplying restaurants, hotels, dhabas, cafes, and caterers. Keep messages concise, warm, action-oriented, and suitable for WhatsApp or phone outreach in Indian Rupees (₹).' +
        langDirective;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt.trim(),
        config: {
          systemInstruction:
            typeof systemInstruction === 'string' && systemInstruction.trim()
              ? systemInstruction.trim() + langDirective
              : defaultSystemInstruction,
        },
      });

      const text = response.text ?? '';
      if (!text) {
        res.status(502).json({ error: 'No response text was returned by Gemini.' });
        return;
      }

      res.json({ text });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unexpected error while calling Gemini API.';
      const status =
        message.includes('PERMISSION_DENIED') || message.includes('403')
          ? 403
          : message.includes('RESOURCE_EXHAUSTED') || message.includes('429')
            ? 429
            : message.includes('NOT_FOUND') || message.includes('404')
              ? 404
              : 500;

      res.status(status).json({ error: message });
    }
  });

  app.post('/api/ai/segment-customers', async (req, res) => {
    try {
      const { customers, businessName, language } = req.body ?? {};

      if (!Array.isArray(customers) || customers.length === 0) {
        res.status(400).json({ error: 'Please add at least one customer before running AI segmentation.' });
        return;
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error:
            'Gemini AI is not configured yet. Please add GEMINI_API_KEY in Settings > Secrets and try again.',
        });
        return;
      }

      const targetLang =
        language === 'Kannada' || language === 'Hindi' || language === 'English'
          ? language
          : 'English';
      const langDirective =
        targetLang === 'Kannada'
          ? 'Write groupName and recommendedApproach strictly in natural Kannada (ಕನ್ನಡ script). Keep customer names in members exact as provided.'
          : targetLang === 'Hindi'
            ? 'Write groupName and recommendedApproach strictly in natural Hindi (Devanagari script हिन्दी). Keep customer names in members exact as provided.'
            : 'Write groupName and recommendedApproach in clear Indian English.';

      const compactCustomers = customers.slice(0, 60).map((c) => ({
        name: String(c.name ?? ''),
        type: String(c.type ?? ''),
        area: String(c.area ?? ''),
        monthlyOrderValue: Number(c.monthlyOrderValue ?? 0),
        orderFrequency: String(c.orderFrequency ?? ''),
      }));

      const prompt = `Distributor: ${typeof businessName === 'string' && businessName.trim() ? businessName.trim() : 'Bidar Food Distributor'}.
Analyze these foodservice B2B customers in Bidar, Karnataka and organize them into 3 to 5 practical marketing segments (for example: Star Hotels, High-Volume Dhabas, Bulk Wedding Caterers, Neighborhood Cafes, Daily Family Restaurants).
Every customer from the input list must appear in exactly one group's members array.
Compute accurate group size and average monthly spend (averageSpend in INR integer) from the provided monthlyOrderValue numbers, and provide a tailored, practical recommended marketing approach for each group.
${langDirective}

Customers JSON:
${JSON.stringify(compactCustomers)}`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction:
            `You are a B2B food distribution marketing strategist in Bidar, Karnataka. ${langDirective} Return concise, practical customer segments strictly following the JSON schema.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                groupName: {
                  type: Type.STRING,
                  description: 'Clear segment name such as Star Hotels or Budget Dhabas.',
                },
                size: {
                  type: Type.INTEGER,
                  description: 'Number of customers in this group.',
                },
                averageSpend: {
                  type: Type.NUMBER,
                  description: 'Average monthly order value in INR for members in this group.',
                },
                members: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: 'Exact customer names belonging to this segment.',
                },
                recommendedApproach: {
                  type: Type.STRING,
                  description: 'Practical marketing & outreach approach for this segment.',
                },
              },
              required: [
                'groupName',
                'size',
                'averageSpend',
                'members',
                'recommendedApproach',
              ],
            },
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Gemini returned an empty response. Please try again.' });
        return;
      }

      let segments: unknown;
      try {
        segments = JSON.parse(rawText);
      } catch {
        res.status(502).json({
          error: 'Could not parse AI segmentation output cleanly. Please try again.',
        });
        return;
      }

      if (!Array.isArray(segments)) {
        res.status(502).json({ error: 'Unexpected AI segmentation format. Please try again.' });
        return;
      }

      res.json({ segments });
    } catch (err: unknown) {
      const rawMessage =
        err instanceof Error ? err.message : 'Unexpected error while segmenting customers.';
      const status =
        rawMessage.includes('PERMISSION_DENIED') || rawMessage.includes('403')
          ? 403
          : rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')
            ? 429
            : rawMessage.includes('NOT_FOUND') || rawMessage.includes('404')
              ? 404
              : 500;

      const friendlyMessage =
        status === 403
          ? 'Gemini API key permission denied. Please verify GEMINI_API_KEY in Settings > Secrets.'
          : status === 429
            ? 'Gemini API rate limit reached. Please wait a moment and try again.'
            : rawMessage;

      res.status(status).json({ error: friendlyMessage });
    }
  });

  app.post('/api/ai/content-studio', async (req, res) => {
    try {
      const { product, customerGroup, platform, tone, language, businessName } = req.body ?? {};

      if (!product || !product.name) {
        res.status(400).json({ error: 'Please select a product before generating captions.' });
        return;
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error:
            'Gemini AI is not configured yet. Please add GEMINI_API_KEY in Settings > Secrets and try again.',
        });
        return;
      }

      const targetLang =
        language === 'Kannada' || language === 'Hindi' || language === 'English'
          ? language
          : 'English';

      const langDirective =
        targetLang === 'Kannada'
          ? 'Write ALL titles, captions, and hashtags strictly in natural Kannada (ಕನ್ನಡ script) suitable for Karnataka food distributors and kitchen owners.'
          : targetLang === 'Hindi'
            ? 'Write ALL titles, captions, and hashtags strictly in natural Hindi (Devanagari script हिन्दी) suitable for Indian food distributors and kitchen owners.'
            : 'Write ALL titles, captions, and hashtags in clear, warm Indian English.';

      const prompt = `Business: ${typeof businessName === 'string' && businessName.trim() ? businessName.trim() : 'Bidar Food Distributor'} (Bidar, Karnataka).
Product: ${String(product.name)} (${String(product.category || '')}) — Price ₹${Number(product.price || 0)}/${String(product.unit || 'unit')}, Stock: ${Number(product.stock || 0)} ${String(product.unit || '')}, Expiry: ${String(product.expiryDate || '')}.
Target Customer Group: ${String(customerGroup || 'All Bidar Kitchens')}.
Platform: ${String(platform || 'WhatsApp')}.
Tone: ${String(tone || 'Friendly')}.
Selected Language: ${targetLang}.

${langDirective}

Generate exactly 3 distinct, ready-to-send marketing caption options tailored for ${String(platform || 'WhatsApp')} in a ${String(tone || 'Friendly')} tone.
Each option MUST include relevant food/business emojis and 3 to 5 relevant hashtags.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: `You are MarketMate AI Content Studio for Bidar wholesale food distributors. ${langDirective} Return strictly 3 caption options following the JSON schema.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: {
                  type: Type.STRING,
                  description: `Short 2-5 word angle title in ${targetLang}.`,
                },
                caption: {
                  type: Type.STRING,
                  description: `Complete marketing post caption with emojis in ${targetLang}, tailored to the platform and tone.`,
                },
                hashtags: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: `3 to 5 hashtags (starting with #) in ${targetLang} or local food trade terms.`,
                },
              },
              required: ['title', 'caption', 'hashtags'],
            },
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Gemini returned an empty response. Please try again.' });
        return;
      }

      let options: unknown;
      try {
        options = JSON.parse(rawText);
      } catch {
        res.status(502).json({ error: 'Could not parse generated captions. Please try again.' });
        return;
      }

      if (!Array.isArray(options) || options.length === 0) {
        res.status(502).json({ error: 'Unexpected caption format received. Please try again.' });
        return;
      }

      res.json({ options: options.slice(0, 3) });
    } catch (err: unknown) {
      const rawMessage =
        err instanceof Error ? err.message : 'Unexpected error while generating captions.';
      const status =
        rawMessage.includes('PERMISSION_DENIED') || rawMessage.includes('403')
          ? 403
          : rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')
            ? 429
            : rawMessage.includes('NOT_FOUND') || rawMessage.includes('404')
              ? 404
              : 500;

      const friendlyMessage =
        status === 403
          ? 'Gemini API key permission denied. Please verify GEMINI_API_KEY in Settings > Secrets.'
          : status === 429
            ? 'Gemini API rate limit reached. Please wait a moment and try again.'
            : rawMessage;

      res.status(status).json({ error: friendlyMessage });
    }
  });

  app.post('/api/ai/suggest-campaigns', async (req, res) => {
    try {
      const { products, customerGroups, currentMonth, year, monthIndex, language, businessName } =
        req.body ?? {};

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error:
            'Gemini AI is not configured yet. Please add GEMINI_API_KEY in Settings > Secrets and try again.',
        });
        return;
      }

      const targetLang =
        language === 'Kannada' || language === 'Hindi' || language === 'English'
          ? language
          : 'English';

      const langDirective =
        targetLang === 'Kannada'
          ? 'Write ALL campaign fields (title, goal, targetGroup, offer, channel, seasonalHook) strictly in natural Kannada (ಕನ್ನಡ script).'
          : targetLang === 'Hindi'
            ? 'Write ALL campaign fields (title, goal, targetGroup, offer, channel, seasonalHook) strictly in natural Hindi (Devanagari script हिन्दी).'
            : 'Write ALL campaign fields in clear, practical Indian English.';

      const now = new Date();
      const targetYear = typeof year === 'number' ? year : now.getFullYear();
      const targetMonthIdx = typeof monthIndex === 'number' ? monthIndex : now.getMonth();
      const monthPrefix = `${targetYear}-${String(targetMonthIdx + 1).padStart(2, '0')}`;

      const compactProducts = Array.isArray(products)
        ? products.slice(0, 20).map((p) => ({
            name: String(p.name ?? ''),
            category: String(p.category ?? ''),
            price: Number(p.price ?? 0),
            unit: String(p.unit ?? ''),
            stock: Number(p.stock ?? 0),
            expiryDate: String(p.expiryDate ?? ''),
          }))
        : [];

      const compactGroups = Array.isArray(customerGroups) ? customerGroups.slice(0, 15) : [];

      const prompt = `Business: ${typeof businessName === 'string' && businessName.trim() ? businessName.trim() : 'Bidar Food Distributor'} in Bidar, Karnataka.
Current Month: ${String(currentMonth || monthPrefix)} (dates must use YYYY-MM-DD within ${monthPrefix}-01 to ${monthPrefix}-28).
Selected Language: ${targetLang}.
${langDirective}

Products Available:
${JSON.stringify(compactProducts)}

Customer Groups:
${JSON.stringify(compactGroups)}

Suggest exactly 3 practical B2B food distribution marketing campaigns for Bidar, Karnataka tied to the current season (local Karnataka festivals, wedding season, monsoon/winter demand, or short-shelf stock clearance).
For each campaign include: title, goal, targetGroup, offer, channel (e.g. WhatsApp Broadcast, Phone Follow-up, Combo Flyer), startDate (YYYY-MM-DD), endDate (YYYY-MM-DD), budgetInr (realistic small-distributor budget in INR integer like 500 to 3000), and seasonalHook.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: `You are a practical B2B food wholesale campaign planner for Bidar, Karnataka. ${langDirective} Always return strictly 3 campaigns as JSON matching the schema. Dates must be valid YYYY-MM-DD strings.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                goal: { type: Type.STRING },
                targetGroup: { type: Type.STRING },
                offer: { type: Type.STRING },
                channel: { type: Type.STRING },
                startDate: { type: Type.STRING, description: 'YYYY-MM-DD start date' },
                endDate: { type: Type.STRING, description: 'YYYY-MM-DD end date' },
                budgetInr: { type: Type.INTEGER, description: 'Estimated budget in Indian Rupees' },
                seasonalHook: {
                  type: Type.STRING,
                  description: 'Seasonal tie-in such as Wedding Season, Monsoon, or Festival.',
                },
              },
              required: [
                'title',
                'goal',
                'targetGroup',
                'offer',
                'channel',
                'startDate',
                'endDate',
                'budgetInr',
                'seasonalHook',
              ],
            },
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Gemini returned an empty response. Please try again.' });
        return;
      }

      let ideas: unknown;
      try {
        ideas = JSON.parse(rawText);
      } catch {
        res.status(502).json({ error: 'Could not parse campaign ideas cleanly. Please try again.' });
        return;
      }

      if (!Array.isArray(ideas) || ideas.length === 0) {
        res.status(502).json({ error: 'Unexpected campaign format received. Please try again.' });
        return;
      }

      res.json({ ideas: ideas.slice(0, 3) });
    } catch (err: unknown) {
      const rawMessage =
        err instanceof Error ? err.message : 'Unexpected error while suggesting campaigns.';
      const status =
        rawMessage.includes('PERMISSION_DENIED') || rawMessage.includes('403')
          ? 403
          : rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')
            ? 429
            : rawMessage.includes('NOT_FOUND') || rawMessage.includes('404')
              ? 404
              : 500;

      const friendlyMessage =
        status === 403
          ? 'Gemini API key permission denied. Please verify GEMINI_API_KEY in Settings > Secrets.'
          : status === 429
            ? 'Gemini API rate limit reached. Please wait a moment and try again.'
            : rawMessage;

      res.status(status).json({ error: friendlyMessage });
    }
  });

  app.post('/api/ai/offers', async (req, res) => {
    try {
      const { products, customerGroups, focusProduct, language, businessName } = req.body ?? {};

      if (!Array.isArray(products) || products.length === 0) {
        res.status(400).json({ error: 'Please add products or load demo data before generating offers.' });
        return;
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error:
            'Gemini AI is not configured yet. Please add GEMINI_API_KEY in Settings > Secrets and try again.',
        });
        return;
      }

      const targetLang =
        language === 'Kannada' || language === 'Hindi' || language === 'English'
          ? language
          : 'English';

      const langDirective =
        targetLang === 'Kannada'
          ? 'Write ALL text fields (productName, discount, targetGroup, whatsappMessage) strictly in natural Kannada (ಕನ್ನಡ script).'
          : targetLang === 'Hindi'
            ? 'Write ALL text fields (productName, discount, targetGroup, whatsappMessage) strictly in natural Hindi (Devanagari script हिन्दी).'
            : 'Write ALL text fields in clear, practical Indian English.';

      const compactProducts = products.slice(0, 20).map((p) => ({
        name: String(p.name ?? ''),
        category: String(p.category ?? ''),
        price: Number(p.price ?? 0),
        unit: String(p.unit ?? ''),
        stock: Number(p.stock ?? 0),
        expiryDate: String(p.expiryDate ?? ''),
      }));

      const groups =
        Array.isArray(customerGroups) && customerGroups.length > 0
          ? customerGroups
          : ['Restaurants', 'Hotels', 'Dhabas', 'Cafes', 'Caterers'];

      const focusInstruction =
        focusProduct && focusProduct.name
          ? `Prioritize "${String(focusProduct.name)}" (price ₹${Number(focusProduct.price || 0)}/${String(focusProduct.unit || '')}, stock ${Number(focusProduct.stock || 0)}, expiry ${String(focusProduct.expiryDate || '')}) especially for the near-expiry clearance offer.`
          : 'Prioritize products whose expiryDate is within the next 1-3 days for the near-expiry clearance offer.';

      const prompt = `Business: ${typeof businessName === 'string' && businessName.trim() ? businessName.trim() : 'Farm Fresh Supply, Bidar'} in Bidar, Karnataka.
Selected Language: ${targetLang}.
${langDirective}
${focusInstruction}

Products JSON:
${JSON.stringify(compactProducts)}

Customer Groups:
${JSON.stringify(groups)}

Generate strictly 4 distinct B2B foodservice offers—exactly one of each of these 4 offerType values:
1. "bulk-tier discount"
2. "near-expiry clearance"
3. "loyalty reward"
4. "first-order offer"

For each offer provide:
- offerType (one of the exact 4 strings above)
- productName (specific product from the list)
- discount (clear wholesale deal in ₹ or %, e.g., "15% off on 5+ kg" or "₹60 off per crate")
- targetGroup (best matching Bidar customer group)
- expectedExtraOrders (realistic integer like 3 to 12)
- foodSavedKg (estimated kg of food saved from spoilage/waste, realistic integer like 10 to 60 for near-expiry or perishable items, 0-15 for dry goods)
- whatsappMessage (ready-to-send WhatsApp promo message with pricing and call to action in ${targetLang}).`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: `You are MarketMate AI Offers Strategist for Bidar wholesale food distributors. ${langDirective} Return strictly 4 JSON offers matching the required schema.`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                offerType: {
                  type: Type.STRING,
                  description:
                    'Must be one of: bulk-tier discount, near-expiry clearance, loyalty reward, first-order offer',
                },
                productName: { type: Type.STRING },
                discount: { type: Type.STRING },
                targetGroup: { type: Type.STRING },
                expectedExtraOrders: { type: Type.INTEGER },
                foodSavedKg: { type: Type.NUMBER },
                whatsappMessage: { type: Type.STRING },
              },
              required: [
                'offerType',
                'productName',
                'discount',
                'targetGroup',
                'expectedExtraOrders',
                'foodSavedKg',
                'whatsappMessage',
              ],
            },
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Gemini returned an empty response. Please try again.' });
        return;
      }

      let offers: unknown;
      try {
        offers = JSON.parse(rawText);
      } catch {
        res.status(502).json({ error: 'Could not parse AI offers cleanly. Please try again.' });
        return;
      }

      if (!Array.isArray(offers) || offers.length === 0) {
        res.status(502).json({ error: 'Unexpected AI offers format received. Please try again.' });
        return;
      }

      res.json({ offers: offers.slice(0, 4) });
    } catch (err: unknown) {
      const rawMessage =
        err instanceof Error ? err.message : 'Unexpected error while generating AI offers.';
      const status =
        rawMessage.includes('PERMISSION_DENIED') || rawMessage.includes('403')
          ? 403
          : rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')
            ? 429
            : rawMessage.includes('NOT_FOUND') || rawMessage.includes('404')
              ? 404
              : 500;

      const friendlyMessage =
        status === 403
          ? 'Gemini API key permission denied. Please verify GEMINI_API_KEY in Settings > Secrets.'
          : status === 429
            ? 'Gemini API rate limit reached. Please wait a moment and try again.'
            : rawMessage;

      res.status(status).json({ error: friendlyMessage });
    }
  });

  function resolveLangDirective(language: unknown): { targetLang: string; langDirective: string } {
    const targetLang =
      language === 'Kannada' || language === 'Hindi' || language === 'English'
        ? language
        : 'English';
    const langDirective =
      targetLang === 'Kannada'
        ? 'Write ALL output text strictly in simple, everyday Kannada (ಕನ್ನಡ script) that common local shopkeepers and food suppliers easily understand.'
        : targetLang === 'Hindi'
          ? 'Write ALL output text strictly in simple, everyday Hindi (Devanagari script हिन्दी) that common local shopkeepers and food suppliers easily understand.'
          : 'Write ALL output text in simple, clear Indian English.';
    return { targetLang, langDirective };
  }

  function sendFriendlyGeminiError(res: express.Response, err: unknown, fallback: string) {
    const rawMessage = err instanceof Error ? err.message : fallback;
    const status =
      rawMessage.includes('PERMISSION_DENIED') || rawMessage.includes('403')
        ? 403
        : rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')
          ? 429
          : rawMessage.includes('NOT_FOUND') || rawMessage.includes('404')
            ? 404
            : 500;
    const friendlyMessage =
      status === 403
        ? 'Gemini API key permission denied. Please verify GEMINI_API_KEY in Settings > Secrets.'
        : status === 429
          ? 'Gemini API rate limit reached. Please wait a moment and try again.'
          : rawMessage;
    res.status(status).json({ error: friendlyMessage });
  }

  app.post('/api/ai/assistant', async (req, res) => {
    try {
      const { message, history, businessData, language } = req.body ?? {};
      if (typeof message !== 'string' || !message.trim()) {
        res.status(400).json({ error: 'Please enter a question for the AI Assistant.' });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      const { targetLang, langDirective } = resolveLangDirective(language);

      const contextSummary = {
        profile: businessData?.profile?.businessName || 'Bidar Food Distributor',
        city: businessData?.profile?.city || 'Bidar, Karnataka',
        products: Array.isArray(businessData?.products)
          ? businessData.products.slice(0, 25)
          : [],
        customers: Array.isArray(businessData?.customers)
          ? businessData.customers.slice(0, 25).map((c: Record<string, unknown>) => ({
              name: c.name,
              type: c.type,
              area: c.area,
              monthlyOrderValue: c.monthlyOrderValue,
              orderFrequency: c.orderFrequency,
              lastOrderDate: c.lastOrderDate,
            }))
          : [],
        campaigns: Array.isArray(businessData?.campaigns)
          ? businessData.campaigns.slice(0, 10)
          : [],
        offers: Array.isArray(businessData?.offers) ? businessData.offers.slice(0, 10) : [],
      };

      const priorTurns = Array.isArray(history)
        ? history
            .slice(-6)
            .map((h: Record<string, unknown>) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${String(h.text || '')}`)
            .join('\n')
        : '';

      const prompt = `Distributor Data Context (JSON):
${JSON.stringify(contextSummary)}

${priorTurns ? `Recent Conversation:\n${priorTurns}\n` : ''}
User Question: ${message.trim()}

Answer concisely and practically using ONLY the actual products, customers, campaigns, and numbers above. Today's date is ${new Date().toISOString().split('T')[0]}.
${langDirective}`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction: `You are MarketMate AI Business Assistant for a Bidar food distributor. Be warm, brief (3-6 sentences or concise bullet points), specific to their actual data, and practical. ${langDirective} Always respond in ${targetLang}.`,
        },
      });

      const reply = (response.text ?? '').trim();
      if (!reply) {
        res.status(502).json({ error: 'Gemini returned an empty reply. Please try again.' });
        return;
      }
      res.json({ reply });
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Failed to get AI Assistant response.');
    }
  });

  app.post('/api/ai/parse-voice-command', async (req, res) => {
    try {
      const { transcript, productNames, customerGroups } = req.body ?? {};
      if (typeof transcript !== 'string' || !transcript.trim()) {
        res.status(400).json({ error: 'No voice transcript provided.' });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }

      const prompt = `Spoken user command: "${transcript.trim()}"
Available products: ${JSON.stringify(Array.isArray(productNames) ? productNames : [])}
Available customer groups: ${JSON.stringify(Array.isArray(customerGroups) ? customerGroups : ['All Bidar Kitchens', 'Restaurants', 'Hotels', 'Dhabas', 'Cafes', 'Caterers'])}

Determine if the user is asking to create/make/write a marketing post, message, or caption for a product/customer group on WhatsApp, Instagram, SMS, or Facebook.
If yes, set isContentCommand = true and pick the best matching productName (exact match from Available products if possible), customerGroup, platform ("WhatsApp" | "Instagram" | "SMS" | "Facebook"), and tone ("Friendly" | "Professional" | "Festive" | "Urgent").
Otherwise set isContentCommand = false.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              isContentCommand: { type: Type.BOOLEAN },
              productName: { type: Type.STRING },
              customerGroup: { type: Type.STRING },
              platform: { type: Type.STRING },
              tone: { type: Type.STRING },
            },
            required: ['isContentCommand', 'productName', 'customerGroup', 'platform', 'tone'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json(parsed);
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Failed to interpret voice command.');
    }
  });

  app.post('/api/ai/profile-bio', async (req, res) => {
    try {
      const { profile, language } = req.body ?? {};
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      const { targetLang, langDirective } = resolveLangDirective(language);

      const prompt = `Business details:
Name: ${String(profile?.businessName || 'Food Supply Business')}
Owner: ${String(profile?.ownerName || '')}
City: ${String(profile?.city || 'Bidar, Karnataka')}
Categories: ${JSON.stringify(profile?.productCategories || [])}
Delivery Areas: ${JSON.stringify(profile?.deliveryAreas || [])}
Delivery Hours: ${String(profile?.deliveryHours || '')}

Create:
1. A catchy 5-9 word business tagline.
2. A short 2-3 sentence trustworthy business description/bio for Bidar restaurants, hotels, dhabas, cafes, and caterers.
${langDirective} (Language: ${targetLang})`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              tagline: { type: Type.STRING },
              bio: { type: Type.STRING },
            },
            required: ['tagline', 'bio'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json(parsed);
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Failed to generate business bio.');
    }
  });

  app.post('/api/ai/photo-to-post', async (req, res) => {
    try {
      const { imageBase64, mimeType, language, businessName } = req.body ?? {};
      if (typeof imageBase64 !== 'string' || !imageBase64) {
        res.status(400).json({ error: 'Please select or capture a product photo first.' });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      const { targetLang, langDirective } = resolveLangDirective(language);

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                data: imageBase64,
                mimeType: typeof mimeType === 'string' && mimeType ? mimeType : 'image/jpeg',
              },
            },
            {
              text: `Identify the wholesale food item in this photo for ${String(businessName || 'a Bidar food distributor')}.
Return JSON with:
- productName: clear wholesale item name
- category: pick best match from ("Dairy & Paneer", "Fresh Produce", "Grains & Pulses", "Oils & Spices", "Poultry & Frozen", "Beverages & Dry Goods")
- freshness: short freshness label ("Very Fresh", "Good Quality", or "Sell Fast")
- qualityNote: 1 short sentence estimating freshness & quality visible in the photo
- suggestedPrice: realistic Bidar wholesale INR number (integer)
- suggestedUnit: unit like "kg", "crate", "bag", "tray", or "pack"
- marketingCaption: a ready WhatsApp marketing post with emojis for Bidar restaurants and hotels.
${langDirective} (Language: ${targetLang})`,
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              productName: { type: Type.STRING },
              category: { type: Type.STRING },
              freshness: { type: Type.STRING },
              qualityNote: { type: Type.STRING },
              suggestedPrice: { type: Type.INTEGER },
              suggestedUnit: { type: Type.STRING },
              marketingCaption: { type: Type.STRING },
            },
            required: [
              'productName',
              'category',
              'freshness',
              'qualityNote',
              'suggestedPrice',
              'suggestedUnit',
              'marketingCaption',
            ],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json(parsed);
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Could not analyze product photo.');
    }
  });

  app.post('/api/ai/demand-forecast', async (req, res) => {
    try {
      const { products, customers, currentMonth, language } = req.body ?? {};
      if (!Array.isArray(products) || products.length === 0) {
        res.status(400).json({ error: 'Add products first to forecast demand.' });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      const { targetLang, langDirective } = resolveLangDirective(language);

      const prompt = `Month: ${String(currentMonth || new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }))} in Bidar, Karnataka.
Products: ${JSON.stringify(products.slice(0, 15))}
Recent Customer Order Summaries: ${JSON.stringify(
        Array.isArray(customers)
          ? customers.slice(0, 15).map((c: Record<string, unknown>) => ({
              type: c.type,
              monthlyOrderValue: c.monthlyOrderValue,
              recentOrders: c.recentOrders,
            }))
          : []
      )}

Predict next week's demand for up to 6 key products from the list.
For each product return:
- productName
- demandLevel: strictly "High", "Medium", or "Low"
- reason: short 1-sentence reason based on order history and season
- recommendedStockToBuy: short clear restock quantity advice (e.g. "Buy 40 kg" or "Hold current stock")
${langDirective} (Language: ${targetLang})`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                productName: { type: Type.STRING },
                demandLevel: { type: Type.STRING },
                reason: { type: Type.STRING },
                recommendedStockToBuy: { type: Type.STRING },
              },
              required: ['productName', 'demandLevel', 'reason', 'recommendedStockToBuy'],
            },
          },
        },
      });

      const forecasts = JSON.parse((response.text ?? '[]').trim());
      res.json({ forecasts });
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Failed to generate demand forecast.');
    }
  });

  app.post('/api/ai/smart-price', async (req, res) => {
    try {
      const { products, customers, language } = req.body ?? {};
      if (!Array.isArray(products) || products.length === 0) {
        res.status(400).json({ error: 'Add products first to calculate smart prices.' });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      const { targetLang, langDirective } = resolveLangDirective(language);

      const prompt = `Bidar wholesale distributor catalog: ${JSON.stringify(products.slice(0, 12))}
Buyer groups active: ${JSON.stringify(
        Array.isArray(customers) && customers.length > 0
          ? Array.from(new Set(customers.map((c: Record<string, unknown>) => c.type)))
          : ['Restaurants', 'Hotels', 'Dhabas', 'Cafes', 'Caterers']
      )}

Suggest 5 practical AI price recommendations across key products and buyer groups (e.g., Restaurants vs Caterers vs Dhabas vs Cafes).
For each item return:
- productName
- currentPrice (e.g. "₹340 / kg")
- buyerGroup (e.g. "Hotels & Caterers" or "Budget Dhabas")
- suggestedPrice (e.g. "₹325 / kg on 10+ kg")
- rationale: 1 short sentence explaining margin/volume trade-off
${langDirective} (Language: ${targetLang})`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                productName: { type: Type.STRING },
                currentPrice: { type: Type.STRING },
                buyerGroup: { type: Type.STRING },
                suggestedPrice: { type: Type.STRING },
                rationale: { type: Type.STRING },
              },
              required: [
                'productName',
                'currentPrice',
                'buyerGroup',
                'suggestedPrice',
                'rationale',
              ],
            },
          },
        },
      });

      const prices = JSON.parse((response.text ?? '[]').trim());
      res.json({ prices });
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Failed to generate smart price estimates.');
    }
  });

  app.post('/api/ai/poster', async (req, res) => {
    try {
      const { productName, priceText, caption, businessName, phone, language } = req.body ?? {};
      if (!productName) {
        res.status(400).json({ error: 'Please choose a product for the poster.' });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      const { targetLang, langDirective } = resolveLangDirective(language);

      const prompt = `Create clean promotional poster text for a Bidar food distributor WhatsApp/Instagram flyer.
Business: ${String(businessName || 'Farm Fresh Supply, Bidar')}
Phone: ${String(phone || '')}
Product: ${String(productName)}
Price: ${String(priceText || '')}
Caption context: ${String(caption || '')}

Return JSON with concise poster blocks:
- offerBadge (2-4 words, e.g., "FRESH MORNING STOCK")
- headline (4-7 punchy words)
- subheadline (8-12 clear words)
- priceLine (short price/unit callout)
- ctaText (3-6 words, e.g., "Order Before 10 AM")
- footerNote (business name + city/phone)
${langDirective} (Language: ${targetLang})`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              offerBadge: { type: Type.STRING },
              headline: { type: Type.STRING },
              subheadline: { type: Type.STRING },
              priceLine: { type: Type.STRING },
              ctaText: { type: Type.STRING },
              footerNote: { type: Type.STRING },
            },
            required: [
              'offerBadge',
              'headline',
              'subheadline',
              'priceLine',
              'ctaText',
              'footerNote',
            ],
          },
        },
      });

      const poster = JSON.parse((response.text ?? '{}').trim());
      res.json({ poster });
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Failed to generate AI poster.');
    }
  });

  app.post('/api/ai/customer-reply', async (req, res) => {
    try {
      const { buyerMessage, businessName, products, language } = req.body ?? {};
      if (typeof buyerMessage !== 'string' || !buyerMessage.trim()) {
        res.status(400).json({ error: 'Please paste or speak a buyer message first.' });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      const { targetLang, langDirective } = resolveLangDirective(language);

      const prompt = `You are replying on behalf of ${String(businessName || 'Farm Fresh Supply, Bidar')} to a local hotel/restaurant/dhaba buyer on WhatsApp.
Catalog context: ${JSON.stringify(Array.isArray(products) ? products.slice(0, 12) : [])}
Buyer's WhatsApp message: "${buyerMessage.trim()}"

Write a warm, respectful, solution-focused WhatsApp reply addressing their price question, order request, or complaint directly. Keep it short (3-5 lines).
${langDirective} (Language: ${targetLang})`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
      });

      const reply = (response.text ?? '').trim();
      if (!reply) {
        res.status(502).json({ error: 'Empty reply returned. Please try again.' });
        return;
      }
      res.json({ reply });
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Failed to draft customer reply.');
    }
  });

  app.post('/api/ai/churn-risk', async (req, res) => {
    try {
      const { customers, businessName, language } = req.body ?? {};
      if (!Array.isArray(customers) || customers.length === 0) {
        res.status(400).json({ error: 'Add customers first to check order drop-offs.' });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      const { targetLang, langDirective } = resolveLangDirective(language);

      const todayISO = new Date().toISOString().split('T')[0];
      const prompt = `Today's date: ${todayISO}.
Business: ${String(businessName || 'Farm Fresh Supply, Bidar')}.
Customers: ${JSON.stringify(
        customers.slice(0, 25).map((c: Record<string, unknown>) => ({
          name: c.name,
          type: c.type,
          area: c.area,
          monthlyOrderValue: c.monthlyOrderValue,
          orderFrequency: c.orderFrequency,
          lastOrderDate: c.lastOrderDate,
        }))
      )}

Identify 3 to 5 buyers whose lastOrderDate is overdue compared to their expected orderFrequency or whose orders have slowed down, so they might stop ordering.
For each flagged buyer return:
- customerName
- customerType
- riskReason (short 1-sentence reason mentioning days since last order vs usual cadence)
- winBackMessage (friendly, warm WhatsApp win-back message with a small incentive)
${langDirective} (Language: ${targetLang})`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                customerName: { type: Type.STRING },
                customerType: { type: Type.STRING },
                riskReason: { type: Type.STRING },
                winBackMessage: { type: Type.STRING },
              },
              required: ['customerName', 'customerType', 'riskReason', 'winBackMessage'],
            },
          },
        },
      });

      const alerts = JSON.parse((response.text ?? '[]').trim());
      res.json({ alerts });
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Failed to check buyers at risk.');
    }
  });

  app.post('/api/ai/daily-insights', async (req, res) => {
    try {
      const { products, customers, campaigns, offers, businessName, language } = req.body ?? {};
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      const { targetLang, langDirective } = resolveLangDirective(language);

      const prompt = `Today's date: ${new Date().toISOString().split('T')[0]}.
Business: ${String(businessName || 'Farm Fresh Supply, Bidar')}.
Products: ${JSON.stringify(Array.isArray(products) ? products.slice(0, 15) : [])}
Customers count: ${Array.isArray(customers) ? customers.length : 0}
Sample Customers: ${JSON.stringify(
        Array.isArray(customers)
          ? customers.slice(0, 10).map((c: Record<string, unknown>) => ({
              name: c.name,
              type: c.type,
              lastOrderDate: c.lastOrderDate,
              monthlyOrderValue: c.monthlyOrderValue,
            }))
          : []
      )}
Past Campaigns: ${JSON.stringify(Array.isArray(campaigns) ? campaigns.slice(0, 5) : [])}
Active Offers: ${JSON.stringify(Array.isArray(offers) ? offers.slice(0, 5) : [])}

Return strictly 3 short, specific "AI Insights of the Day" action tips based on this data (e.g., "Paneer expires in 1 day. Offer 15% to cafes.").
Each insight has:
- title (3-6 words)
- actionTip (1-2 crisp sentences with concrete numbers/items)
- priority ("Urgent", "Growth", or "Retention")
${langDirective} (Language: ${targetLang})`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                actionTip: { type: Type.STRING },
                priority: { type: Type.STRING },
              },
              required: ['title', 'actionTip', 'priority'],
            },
          },
        },
      });

      const insights = JSON.parse((response.text ?? '[]').trim());
      res.json({ insights: Array.isArray(insights) ? insights.slice(0, 3) : [] });
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Failed to load daily AI insights.');
    }
  });

  app.post('/api/ai/campaign-coach', async (req, res) => {
    try {
      const { campaign, businessName, language } = req.body ?? {};
      if (!campaign || !campaign.title) {
        res.status(400).json({ error: 'Please select a campaign to review.' });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      const { targetLang, langDirective } = resolveLangDirective(language);

      const prompt = `Review this marketing campaign for ${String(businessName || 'Farm Fresh Supply, Bidar')}:
Campaign: ${JSON.stringify(campaign)}

Evaluate the reply rate, order conversion, revenue, cost ROI, and audience fit.
Return JSON with:
- score (integer 1 to 10)
- scoreReason (1 crisp sentence explaining the score)
- whatWorked (array of 2-3 specific things that went well)
- whatDidntWork (array of 2-3 specific gaps or missed opportunities)
- improvements (array of strictly 5 specific, actionable improvements for next time)
${langDirective} (Language: ${targetLang})`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              score: { type: Type.INTEGER },
              scoreReason: { type: Type.STRING },
              whatWorked: { type: Type.ARRAY, items: { type: Type.STRING } },
              whatDidntWork: { type: Type.ARRAY, items: { type: Type.STRING } },
              improvements: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['score', 'scoreReason', 'whatWorked', 'whatDidntWork', 'improvements'],
          },
        },
      });

      const review = JSON.parse((response.text ?? '{}').trim());
      res.json({ review });
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Failed to analyze campaign with AI Coach.');
    }
  });

  app.post('/api/ai/transcribe-audio', async (req, res) => {
    try {
      const { audioBase64, mimeType, language } = req.body ?? {};
      if (typeof audioBase64 !== 'string' || !audioBase64.trim()) {
        res.status(400).json({ error: 'No audio recording was received.' });
        return;
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini AI is not configured yet. Add GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }

      const { targetLang } = resolveLangDirective(language);
      const safeMime =
        typeof mimeType === 'string' && mimeType.startsWith('audio/')
          ? mimeType.split(';')[0]
          : 'audio/webm';

      const prompt =
        targetLang === 'Kannada'
          ? 'Listen to this audio clip and transcribe ONLY the exact spoken words in simple Kannada (ಕನ್ನಡ script), or English words if the speaker spoke English. Return ONLY the plain transcript text without quotes or explanation.'
          : targetLang === 'Hindi'
            ? 'Listen to this audio clip and transcribe ONLY the exact spoken words in simple Hindi (Devanagari script हिन्दी), or English words if the speaker spoke English. Return ONLY the plain transcript text without quotes or explanation.'
            : 'Listen to this audio clip and transcribe ONLY the exact spoken words in clear English (Indian English / food market terms). Return ONLY the plain transcript text without quotes or explanation.';

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: safeMime,
                  data: audioBase64,
                },
              },
            ],
          },
        ],
      });

      const transcript = (response.text ?? '').trim();
      if (!transcript) {
        res.status(422).json({ error: 'Could not hear clear speech in the recording. Please try again.' });
        return;
      }

      res.json({ transcript });
    } catch (err) {
      sendFriendlyGeminiError(res, err, 'Could not transcribe voice recording right now.');
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MarketMate AI server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
