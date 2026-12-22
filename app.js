import { existsSync, readFileSync, writeFileSync } from 'fs';
import { resolve as _resolve } from 'path';
import 'dotenv/config'; // Only for dev mode
import { getDateTime, formatFilename, logEnvInfo } from './utils.js';
import { NextcloudWebdav } from './NextcloudWebdav.js';
import { DiscordBotApi } from './DiscordBotApi.js';
import { IluccaApi } from './IluccaApi.js';
import { TelegramApi } from './TelegramBotApi.js';

const DATETIME = getDateTime();
const __dirname = _resolve();
const STATE_FILE = _resolve(__dirname, 'state.json');

logEnvInfo();

const loadState = () => {
    try {
        if (existsSync(STATE_FILE)) {
            const data = readFileSync(STATE_FILE, 'utf8').trim();
            if (!data) {
                // Fichier vide
                return { lastLength: 0 };
            }
            return JSON.parse(data);
        }
    } catch (err) {
        console.error('Erreur lecture fichier état ou JSON invalide :', err);
    }
    // Si fichier inexistant ou erreur JSON
    return { lastLength: 0 };
}

const saveState = (state) => {
    try {
        writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
    } catch (err) {
        console.error('Erreur écriture fichier état :', err);
    }
}

const buildDownloadToken = (email, code) => {
    const encodedEmail = Buffer.from(email, 'utf8').toString('base64');
    const encodedCode = Buffer.from(code, 'utf8').toString('base64');
    return `${encodedEmail}:${encodedCode}`;
};

let state = loadState();
(async () => {
    try {
        const api_ilucca = new IluccaApi();
        const response = await api_ilucca.getPayslips();

        const items = response.items;
        if (!Array.isArray(items)) {
            console.error(`[${DATETIME}] - Réponse inattendue de l'API : items n'est pas un tableau.`, response.data || response);
            return;
        }

        console.log(`[${DATETIME}] - Nombre de fiches de paie : ${items.length}`);

        if (items.length > state.lastLength) {

            const firstId = items[0].id;
            const payload = {
                ids: [firstId],
                token: '',
            };
            const ALLOW_DISCORD = process.env.ALLOW_DISCORD_NOTIFICATIONS === "true";
            const ALLOW_TELEGRAM = process.env.TELEGRAM_ALLOW_NOTIFICATIONS === "true";
            const ALLOW_DOWNLOAD = process.env.ALLOW_DOWNLOAD === "true";
            let telegramApi;
            let telegramDownloadChoice = false;
            let tokenEmail;

            if (ALLOW_TELEGRAM) {
                telegramApi = new TelegramApi();
                await telegramApi.sendMessage(process.env.TELEGRAM_CHAT_ID, `\u{1F4B8}\u{1F4B8} - Nouvelle fiche de paie arrivée.`);
                await telegramApi.sendPayslipPrompt(process.env.TELEGRAM_CHAT_ID);
                telegramDownloadChoice = await telegramApi.waitForPayslipDecision(process.env.TELEGRAM_CHAT_ID);
                console.log(`[${DATETIME}] - Choix Telegram : ${telegramDownloadChoice ? 'téléchargement demandé' : 'pas de téléchargement via Telegram'}`);
                
                if (telegramDownloadChoice) {
                    await api_ilucca.getTokenCode({ forceEmail: true, sentToPersonalEmail: true });
                    const userInfo = await api_ilucca.getInfo();
                    const email = userInfo?.data.login;
                    if (typeof email !== 'string' || !email.trim()) {
                        throw new Error('Impossible de récupérer l’adresse e-mail du compte Ilucca.');
                    }

                    tokenEmail = email.trim();
                    const code = await telegramApi.askForDownloadCode(process.env.TELEGRAM_CHAT_ID);
                    payload.token = buildDownloadToken(tokenEmail, code);
                }
            }

            if (!ALLOW_TELEGRAM && !ALLOW_DISCORD) {
                console.log(`[${DATETIME}] - Aucune notification activée.`);
            }

            if (!ALLOW_DOWNLOAD && !telegramDownloadChoice && !ALLOW_DISCORD) {
                console.log(`[${DATETIME}] - Aucun téléchargement demandé.`);
                saveState({ lastLength: items.length });
                return;
            }

            let downloadResponse;
            for (let attempt = 1; attempt <= 5; attempt += 1) {
                try {
                    downloadResponse = await api_ilucca.downloadPayslip(payload);
                    break;
                } catch (error) {
                    if (!telegramDownloadChoice || ![400, 401, 403].includes(error?.response?.status)) {
                        throw error;
                    }

                    if (attempt === 5) {
                        await telegramApi.sendMessage(
                            process.env.TELEGRAM_CHAT_ID,
                            "Code incorrect. Tu as épuisé tes 5 tentatives. Téléchargement annulé."
                        );
                        saveState({ lastLength: items.length });
                        return;
                    }

                    await telegramApi.sendMessage(
                        process.env.TELEGRAM_CHAT_ID,
                        `Code incorrect. Il te reste ${5 - attempt} essai(s).`
                    );
                    const code = await telegramApi.askForDownloadCode(process.env.TELEGRAM_CHAT_ID);
                    payload.token = buildDownloadToken(tokenEmail, code);
                }
            }

            if (downloadResponse.status !== 200) {
                console.error(`[${DATETIME}] - Erreur lors du téléchargement :`, downloadResponse.statusText);
                return;
            }

            const fileName = formatFilename(downloadResponse.headers['content-disposition'].match(/filename="(.+?)"/)[1]);
            console.log(`[${DATETIME}] - Nouvelle fiche détectée, id : ${firstId} - Nom du fichier : ${fileName}`);

            const chunks = [];
            for await (const chunk of downloadResponse.data) {
                chunks.push(chunk);
            }
            const buffer = Buffer.concat(chunks);
            saveState({ lastLength: items.length });

            if (ALLOW_DISCORD) {
                const discordBotApi = new DiscordBotApi();
                await discordBotApi.sendMessage(process.env.DISCORD_CHANNEL_ID, `\u{1F4B8}\u{1F4B8} - Nouvelle fiche de paie arrivé : ${fileName}.`);
            }

            if (telegramDownloadChoice) {
                await telegramApi.sendPayslip(process.env.TELEGRAM_CHAT_ID, fileName, buffer);
            }

            if (ALLOW_DOWNLOAD) {

                console.log(`[${DATETIME}] - Téléchargement activé, la fiche de paie sera sauvegardée.`);
                try {
                    const filePath = `${process.env.NEXTCLOUD_WEBDAV_PATH_TARGET}/${fileName}`;
                    const webdavClient = new NextcloudWebdav();
                    await webdavClient.uploadFile(filePath, buffer);
                    console.log(`[${DATETIME}] - Fichier téléchargé et sauvegardé : ${filePath}`);
                } catch (error) {
                    console.error(`[${DATETIME}] - Erreur lors de l'envoi vers WebDAV :`, error);
                }
            } else {
                console.log(`[${DATETIME}] - Téléchargement désactivé, la fiche de paie ne sera pas sauvegardée sur le serveur WebDAV.`);
                return;
            }
            // Save the new state after processing
            saveState({ lastLength: items.length });


            // Reset state en mémoire
            state = { lastLength: 0 };
        } else {
            console.log(`[${DATETIME}] - Pas de nouvelle fiche de paie.`);
        }
    } catch (error) {
        console.error(`[${DATETIME}] - Erreur lors de la vérification des fiches de paie :`, error.stack || error.message || error);
    }
}
)().catch(err => {
    console.error(`[${DATETIME}] - Erreur inattendue :`, err.stack || err.message || err);
});
