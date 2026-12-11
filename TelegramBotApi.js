import axios from "axios";
import { randomUUID } from "crypto";
import { getDateTime } from "./utils.js";
import "dotenv/config";


export class TelegramApi {
    pendingPayslips = new Map();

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

    async waitForPayslipCode(chatId) {
        await this.sendMessage(chatId, "Merci d'envoyer le code de confirmation de téléchargement. (Si vous ne l'avez pas reçu, réessayez avec l'ancien code ou vérifiez vos emails.)");
        let offset = 0;

        while (true) {
            const response = await this.api.get('/getUpdates', {
                params: {
                    offset,
                    timeout: 30,
                    allowed_updates: ['message']
                },
                timeout: 35000
            });
            const updates = response.data.result;

            if (!response.data.ok || !Array.isArray(updates)) {
                throw new Error('Réponse inattendue de Telegram lors de la lecture du code.');
            }

            for (const update of updates) {
                offset = update.update_id + 1;
                const message = update.message;

                if (String(message?.chat?.id) === String(chatId) && typeof message?.text === 'string' && message.text.trim()) {
                    return message.text.trim();
                }
            }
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

    async sendPayslipDocument(chatId, fileName, fileBuffer) {
        const formData = new FormData();
        formData.append('chat_id', String(chatId));
        formData.append('document', new Blob([fileBuffer], { type: 'application/pdf' }), fileName);
        const response = await this.api.post('/sendDocument', formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return response.data;
    }

    async waitForPayslipDecision(chatId) {
        let offset = 0;

        while (true) {
            const response = await this.api.get('/getUpdates', {
                params: {
                    offset,
                    timeout: 30,
                    allowed_updates: ['callback_query']
                },
                timeout: 35000
            });
            const updates = response.data.result;

            if (!response.data.ok || !Array.isArray(updates)) {
                throw new Error('Réponse inattendue de Telegram lors de la lecture des réponses.');
            }

            for (const update of updates) {
                offset = update.update_id + 1;
                const callback = update.callback_query;
                const callbackData = callback?.data;

                if (!callback || !/^payslip_(yes|no):/.test(callbackData || '')) {
                    continue;
                }

                const [ , decision, requestId] = callbackData.match(/^payslip_(yes|no):(.+)$/);
                const pendingPayslip = this.pendingPayslips.get(requestId);

                if (!pendingPayslip || String(callback.message?.chat.id) !== String(chatId) || String(pendingPayslip.chatId) !== String(chatId)) {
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
                        text: decision === 'yes' ? 'Confirmation reçue.' : 'Téléchargement annulé.'
                    });
                } catch (error) {
                    console.warn(`[${getDateTime()}] - Impossible de confirmer le callback Telegram pour ${chatId}:`, error?.response?.data || error.message || error);
                }

                await this.api.post('/editMessageText', {
                    chat_id: chatId,
                    message_id: callback.message.message_id,
                    text: decision === 'yes'
                        ? `Confirmation reçue. Le code va être demandé.`
                        : `Téléchargement annulé.`,
                    reply_markup: { inline_keyboard: [] }
                });
                this.pendingPayslips.delete(requestId);
                return decision === 'yes';
            }
        }
    }
}