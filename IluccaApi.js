import axios from "axios";
import { getDateTime } from "./utils.js";
import 'dotenv/config'; // Only for dev mode


export class IluccaApi {
    constructor() {
        this.AUTH_TOKEN = process.env.ILUCCA_AUTH_TOKEN;
        this.api = axios.create({
            baseURL: 'https://sivecogroup.ilucca.net',
            headers: {
                'Cookie': `authToken=${this.AUTH_TOKEN}`,
                'Content-Type': 'application/json'
            }
        });
    }
    payslipEndpoint = '/payslip/api/payslips';

    async getInfo() {
        try {
            const response = await this.api.get('/api/v3/users/me?fields=login');
            return response.data;
        } catch (error) {
            console.error(`[${getDateTime()}] - Error fetching info:`, error || error.message);
            throw error;
        }
    }

    async getPayslips() {
        try {
            const response = await this.api.get(`${this.payslipEndpoint}/mine?limit=1000`);
            return response.data;
        } catch (error) {
            console.error(`[${getDateTime()}] - Error fetching payslips:`, error || error.message);
            throw error;
        }
    }
    
    async getTokenCode(payload) {
        try {
            const response = await this.api.post(`${this.payslipEndpoint}/tokens`, payload);
            return response.data;
        } catch (error) {
            console.error(`[${getDateTime()}] - Error fetching token code:`, error || error.message);
            throw error;
        }
    }

    async downloadPayslip(payload) {
        try {
            const response = await this.api.post(`${this.payslipEndpoint}/download`, payload, {
                responseType: 'stream'
            });
            return response;
        } catch (error) {
            console.error(`[${getDateTime()}] - Error downloading payslip:`, error || error.message);
            throw error;
        }
    }
}
