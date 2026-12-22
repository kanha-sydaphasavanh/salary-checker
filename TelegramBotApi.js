import axios from "axios";
import { randomUUID } from "crypto";
import { getDateTime } from "./utils.js";
import "dotenv/config";


export class TelegramApi {
    pendingPayslips = new Map();
    updateOffset = 0;

    constructor() {
        this.api = axios.create({
            baseURL: 'https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN,
            headers: {
                'Content-Type': 'application/json'
            }
        });
    }

    async sendMessage(chatId, text) {
        try {
            const response = await this.api.post(`/sendMessage`, {
                chat_id: chatId,
                text: text
            });
            return response.data;
        } catch (error) {
            console.error(`[${getDateTime()}] - Error sending Telegram message:`, error || error.message);
            throw error;
        }
    }

    async sendPayslipPrompt(chatId) {
        const requestId = randomUUID();
        this.pendingPayslips.set(requestId, { chatId });

        try {
            const response = await this.api.post(`/sendMessage`, {
                chat_id: chatId,
                text: `Souhaites-tu télécharger la nouvelle fiche de paie ?`,
                reply_markup: {
                    inline_keyboard: [[
                        { text: "Oui", callback_data: `payslip_yes:${requestId}` },
                        { text: "Non", callback_data: `payslip_no:${requestId}` }
                    ]]
                }
            });
            return response.data;
        } catch (error) {
            this.pendingPayslips.delete(requestId);
            console.error(`[${getDateTime()}] - Error sending Telegram payslip prompt:`, error || error.message);
            throw error;
        }
    }

    async getUpdates(allowedUpdates) {
        const response = await this.api.get('/getUpdates', {
            params: {
                offset: this.updateOffset,
                timeout: 30,
                allowed_updates: allowedUpdates
            },
            timeout: 35000
        });
        const updates = response.data.result;

        if (!response.data.ok || !Array.isArray(updates)) {
            throw new Error('Réponse inattendue de Telegram lors de la lecture des réponses.');
        }

        return updates;
    }

    async askForDownloadCode(chatId) {
        await this.sendMessage(chatId, "Entre le code reçu pour confirmer le téléchargement :");

        while (true) {
            const updates = await this.getUpdates(['message']);

            for (const update of updates) {
                this.updateOffset = update.update_id + 1;
                const message = update.message;

                if (!message || typeof message.text !== 'string' || String(message.chat?.id) !== String(chatId)) {
                    continue;
                }

                try {
                    await this.api.post('/deleteMessage', { chat_id: chatId, message_id: message.message_id });
                } catch (error) {
                    console.warn(`[${getDateTime()}] - Impossible de supprimer le message contenant le code pour ${chatId}:`, error?.response?.data || error.message || error);
                }

                const code = message.text.trim();
                if (code) {
                    return code;
                }

                await this.sendMessage(chatId, "Le code ne peut pas être vide. Réessaie.");
            }
        }
    }

    async sendPayslip(chatId, fileName, fileBuffer) {
        const formData = new FormData();
        formData.append('chat_id', String(chatId));
        formData.append('document', new Blob([fileBuffer], { type: 'application/pdf' }), fileName);
        await this.api.post('/sendDocument', formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
    }

    async waitForPayslipDecision(chatId) {
        while (true) {
            const updates = await this.getUpdates(['callback_query']);

            for (const update of updates) {
                this.updateOffset = update.update_id + 1;
                const callback = update.callback_query;
                const callbackData = callback?.data;

                if (!callback || !/^payslip_(yes|no):/.test(callbackData || '')) {
                    continue;
                }

                const [, decision, requestId] = callbackData.match(/^payslip_(yes|no):(.+)$/);
                const payslip = this.pendingPayslips.get(requestId);

                if (!payslip || String(callback.message?.chat.id) !== String(chatId) || String(payslip.chatId) !== String(chatId)) {
                    try {
                        await this.api.post('/answerCallbackQuery', {
                            callback_query_id: callback.id,
                            text: "Cette demande n'est plus disponible."
                        });
                    } catch (error) {
                        console.warn(`[${getDateTime()}] - Callback Telegram périmé ou invalide ignoré pour ${chatId}:`, error?.response?.data || error.message || error);
                    }
                    continue;
                }

                try {
                    await this.api.post('/answerCallbackQuery', {
                        callback_query_id: callback.id,
                        text: decision === 'yes' ? 'Code de confirmation requis…' : 'Téléchargement annulé.'
                    });
                } catch (error) {
                    console.warn(`[${getDateTime()}] - Impossible de confirmer le callback Telegram pour ${chatId}:`, error?.response?.data || error.message || error);
                }

                await this.api.post('/editMessageText', {
                    chat_id: chatId,
                    message_id: callback.message.message_id,
                    text: decision === 'yes'
                        ? `Téléchargement confirmé.`
                        : `Téléchargement annulé.`,
                    reply_markup: { inline_keyboard: [] }
                });
                this.pendingPayslips.delete(requestId);
                return decision === 'yes';
            }
        }
    }
}