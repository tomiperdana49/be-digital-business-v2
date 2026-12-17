import { Context } from "hono";
import { ApiResponse } from "../helper/response";
import { BadRequestException, ForbiddenException } from "../helper/exception";
import { PeriodClosureService } from "../service/period-closure.service";
import { PeriodSyncService } from "../service/period-sync.service";
import { config } from "../config/app";

const canClose = (user: any): boolean =>
    config.period.closerEmails.includes(String(user?.email ?? '').toLowerCase());

const parsePeriod = (yearValue: unknown, monthValue: unknown) => {
    const year = Number(yearValue);
    const month = Number(monthValue);
    if (!Number.isInteger(year) || year < 2020 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
        throw new BadRequestException('Valid year and month (1-12) are required');
    }
    return { year, month };
};

export class PeriodClosureController {
    constructor(
        private readonly periodClosureService: PeriodClosureService,
        private readonly periodSyncService: PeriodSyncService,
    ) {}

    async list(c: Context) {
        const closures = await this.periodClosureService.list();
        return ApiResponse.success(c, { closures, canClose: canClose(c.get('user')) }, "Period closures retrieved successfully");
    }

    async status(c: Context) {
        const { year, month } = parsePeriod(c.req.query('year'), c.req.query('month'));
        const status = await this.periodClosureService.status(year, month);
        return ApiResponse.success(c, status, "Period status retrieved successfully");
    }

    async close(c: Context) {
        const user = c.get('user');
        if (!canClose(user)) throw new ForbiddenException('Hanya user tertentu yang bisa close periode');
        const body = await c.req.json();
        const { year, month } = parsePeriod(body.year, body.month);
        await this.periodClosureService.close(year, month, String(user.email));
        return ApiResponse.success(c, null, "Period closed successfully");
    }

    async reopen(c: Context) {
        const user = c.get('user');
        if (!canClose(user)) throw new ForbiddenException('Hanya user tertentu yang bisa membuka periode');
        const { year, month } = parsePeriod(c.req.param('year'), c.req.param('month'));
        await this.periodClosureService.reopen(year, month);
        return ApiResponse.success(c, null, "Period reopened successfully");
    }

    /** Halaman Sync Data: status sync 12 periode terakhir (+ apakah sudah di-close). */
    async syncList(c: Context) {
        const syncs = await this.periodSyncService.recentStatuses();
        const closures = await this.periodClosureService.list();
        const closed = new Set(closures.map(row => `${row.year}-${row.month}`));
        return ApiResponse.success(c, {
            syncs: syncs.map(sync => ({ ...sync, closed: closed.has(`${sync.year}-${sync.month}`) })),
            canSync: canClose(c.get('user')),
        }, "Period sync list retrieved successfully");
    }

    async syncStatus(c: Context) {
        const { year, month } = parsePeriod(c.req.query('year'), c.req.query('month'));
        const status = await this.periodSyncService.status(year, month);
        return ApiResponse.success(c, status, "Period sync status retrieved successfully");
    }

    /** Sync ulang satu periode dari NIS sekarang (sebelum close). Jalan di background; pantau lewat syncStatus. */
    async sync(c: Context) {
        const user = c.get('user');
        if (!canClose(user)) throw new ForbiddenException('Hanya user tertentu yang bisa sync periode');
        const body = await c.req.json();
        const { year, month } = parsePeriod(body.year, body.month);
        await this.periodSyncService.trigger(year, month, String(user.email));
        return ApiResponse.success(c, null, "Period sync started");
    }
}
