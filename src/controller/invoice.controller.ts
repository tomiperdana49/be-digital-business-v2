import { Context } from "hono";
import { ISnapshotService } from "../interface/snapshot.interface";
import { ApiResponse } from "../helper/response";
import { PeriodHelper } from "../helper/period";
import { BadRequestException, NotFoundException } from "../helper/exception";
import { PeriodClosureService } from "../service/period-closure.service";

const VALID_SNAPSHOT_STATUSES = ['new', 'upgrade', 'termin', 'recurring', 'prorate', 'add', 'setup'];
const VALID_SERVICE_TYPES = ['internal', 'resell'];

export class InvoiceController {
    constructor(
        private readonly snapshotService: ISnapshotService,
        private readonly periodClosureService: PeriodClosureService,
        private readonly periodHelper: PeriodHelper = new PeriodHelper(),
    ) {}

    /** Data invoice di periode yang sudah di-close (period_closures) tidak boleh diubah dari admin. */
    private async assertSnapshotPeriodOpen(ai: number, ...newDates: unknown[]) {
        const snapshot = await this.snapshotService.getSnapshotByAi(ai);
        if (!snapshot) throw new NotFoundException('Snapshot not found');
        await this.periodClosureService.assertOpen(
            snapshot.paid_date,
            snapshot.implementator_period_date,
            ...newDates.map(value => (typeof value === 'string' ? value : null))
        );
    }

    async accountManagers(c: Context) {
        const data = await this.snapshotService.getAccountManagers();
        return ApiResponse.success(c, data, "Account managers retrieved successfully");
    }

    async snapshotList(c: Context) {
        const { search, status, type, salesId, month: monthQuery, year: yearQuery, page, limit } = c.req.query();

        const pageNum = Math.max(1, Number(page) || 1);
        const limitNum = Math.min(100, Math.max(1, Number(limit) || 10));
        const serviceType = type === 'internal' || type === 'resell' ? type : undefined;

        const { startDate, endDate } = this.periodHelper.getPeriodFromQuery(monthQuery, yearQuery);

        const data = await this.snapshotService.getSnapshotList({
            search: search || undefined,
            status: status || undefined,
            serviceType,
            salesId: salesId || undefined,
            startDate,
            endDate,
            page: pageNum,
            limit: limitNum
        });

        return ApiResponse.success(c, data, "Snapshot list retrieved successfully");
    }

    async internalInvoice(c: Context) {
        const { month: monthQuery, year: yearQuery } = c.req.query();
        const employeeId = c.req.param('id');

        if (!employeeId) {
            return ApiResponse.error(c, "id is required", 400);
        }

        const { startDate, endDate } = this.periodHelper.getPeriodFromQuery(monthQuery, yearQuery);
        const data = await this.snapshotService.getInternalInvoiceDetail(employeeId, startDate, endDate);
        return ApiResponse.success(c, data, "Internal invoice retrieved successfully");
    }

    async implementatorInvoice(c: Context) {
        const { month: monthQuery, year: yearQuery } = c.req.query();
        const id = c.req.param('id');

        if (!id) {
            return ApiResponse.error(c, "id is required", 400);
        }

        const { startDate, endDate } = this.periodHelper.getPeriodFromQuery(monthQuery, yearQuery);
        const data = await this.snapshotService.getImplementatorInvoiceDetail(id, startDate, endDate);
        return ApiResponse.success(c, data, "Implementator invoice retrieved successfully");
    }

    async resellInvoice(c: Context) {
        const { month: monthQuery, year: yearQuery } = c.req.query();
        const employeeId = c.req.param('id');

        if (!employeeId) {
            return ApiResponse.error(c, "id is required", 400);
        }

        const { startDate, endDate } = this.periodHelper.getPeriodFromQuery(monthQuery, yearQuery);
        const data = await this.snapshotService.getResellInvoiceDetail(employeeId, startDate, endDate);
        return ApiResponse.success(c, data, "Resell invoice retrieved successfully");
    }

    async updateSnapshot(c: Context) {
        const ai = Number(c.req.param('ai'));

        if (!ai || Number.isNaN(ai)) {
            throw new BadRequestException('Valid ai is required');
        }

        const body = await c.req.json();

        if (body.status !== undefined && !VALID_SNAPSHOT_STATUSES.includes(body.status)) {
            throw new BadRequestException(`Invalid status. Must be one of: ${VALID_SNAPSHOT_STATUSES.join(', ')}`);
        }

        if (body.service_type !== undefined && !VALID_SERVICE_TYPES.includes(body.service_type)) {
            throw new BadRequestException(`Invalid service_type. Must be one of: ${VALID_SERVICE_TYPES.join(', ')}`);
        }

        if (body.implementator_period_date === '') body.implementator_period_date = null;
        if (body.implementator_period_date != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.implementator_period_date))) {
            throw new BadRequestException('Invalid implementator_period_date. Must be YYYY-MM-DD or null');
        }

        await this.assertSnapshotPeriodOpen(ai, body.paid_date, body.implementator_period_date);
        const result = await this.snapshotService.updateSnapshot(ai, body);

        if (!result) {
            throw new BadRequestException('No editable fields provided');
        }

        return ApiResponse.success(c, result, "Snapshot updated successfully");
    }

    async referrerCandidates(c: Context) {
        const data = await this.snapshotService.getReferrerCandidates();
        return ApiResponse.success(c, data, "Referrer candidates retrieved successfully");
    }

    /** Isi/ganti pemberi lead (Referral Internal) satu invoice. Tidak mengubah snapshot/is_adjust. */
    async setReferral(c: Context) {
        const ai = Number(c.req.param('ai'));
        if (!ai || Number.isNaN(ai)) {
            throw new BadRequestException('Valid ai is required');
        }

        const body = await c.req.json();
        const referrerId = typeof body.referrerId === 'string' ? body.referrerId.trim() : '';
        if (!referrerId) {
            throw new BadRequestException('referrerId is required');
        }
        const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 255) : null;
        const user = c.get('user');

        await this.assertSnapshotPeriodOpen(ai);
        await this.snapshotService.setReferral(ai, referrerId, note, String(user?.sub ?? ''));
        return ApiResponse.success(c, null, "Referral saved successfully");
    }

    async deleteReferral(c: Context) {
        const ai = Number(c.req.param('ai'));
        if (!ai || Number.isNaN(ai)) {
            throw new BadRequestException('Valid ai is required');
        }

        await this.assertSnapshotPeriodOpen(ai);
        await this.snapshotService.deleteReferral(ai);
        return ApiResponse.success(c, null, "Referral deleted successfully");
    }

    /** Rincian deal referral milik satu pemberi lead di periode (dasar baris "Referral" di Total Commission). */
    async referralInvoice(c: Context) {
        const { month: monthQuery, year: yearQuery } = c.req.query();
        const id = c.req.param('id');

        if (!id) {
            return ApiResponse.error(c, "id is required", 400);
        }

        const { startDate, endDate } = this.periodHelper.getPeriodFromQuery(monthQuery, yearQuery);
        const data = await this.snapshotService.getReferralSummary(id, startDate, endDate);
        return ApiResponse.success(c, data, "Referral invoice retrieved successfully");
    }

    async trainerCandidates(c: Context) {
        const data = await this.snapshotService.getTrainerCandidates();
        return ApiResponse.success(c, data, "Trainer candidates retrieved successfully");
    }

    /**
     * Isi/ganti trainer (Komisi Training Berbayar) satu invoice berstatus setup.
     * Body { trainerIds: string[], accommodation?: number, note?: string }. Tidak mengubah snapshot/is_adjust.
     */
    async setTraining(c: Context) {
        const ai = Number(c.req.param('ai'));
        if (!ai || Number.isNaN(ai)) {
            throw new BadRequestException('Valid ai is required');
        }

        const body = await c.req.json();
        const trainerIds: string[] = Array.isArray(body.trainerIds)
            ? body.trainerIds.filter((id: any) => typeof id === 'string' && id.trim()).map((id: string) => id.trim())
            : [];
        if (trainerIds.length === 0) {
            throw new BadRequestException('trainerIds is required');
        }
        const accommodation = body.accommodation === undefined || body.accommodation === null || body.accommodation === ''
            ? 0
            : Number(body.accommodation);
        if (Number.isNaN(accommodation)) {
            throw new BadRequestException('accommodation must be a number');
        }
        const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 255) : null;
        const user = c.get('user');

        await this.assertSnapshotPeriodOpen(ai);
        await this.snapshotService.setTraining(ai, trainerIds, accommodation, note, String(user?.sub ?? ''));
        return ApiResponse.success(c, null, "Training saved successfully");
    }

    async deleteTraining(c: Context) {
        const ai = Number(c.req.param('ai'));
        if (!ai || Number.isNaN(ai)) {
            throw new BadRequestException('Valid ai is required');
        }

        await this.assertSnapshotPeriodOpen(ai);
        await this.snapshotService.deleteTraining(ai);
        return ApiResponse.success(c, null, "Training deleted successfully");
    }

    /** Rincian invoice training milik satu trainer di periode (dasar baris "Training" di Total Commission). */
    async trainingInvoice(c: Context) {
        const { month: monthQuery, year: yearQuery } = c.req.query();
        const id = c.req.param('id');

        if (!id) {
            return ApiResponse.error(c, "id is required", 400);
        }

        const { startDate, endDate } = this.periodHelper.getPeriodFromQuery(monthQuery, yearQuery);
        const data = await this.snapshotService.getTrainingSummary(id, startDate, endDate);
        return ApiResponse.success(c, data, "Training invoice retrieved successfully");
    }

    async implementatorChurn(c: Context) {
        const { month: monthQuery, year: yearQuery } = c.req.query();
        const id = c.req.param('id');

        if (!id) {
            return ApiResponse.error(c, "id is required", 400);
        }

        const { startDate, endDate } = this.periodHelper.getPeriodFromQuery(monthQuery, yearQuery);
        const data = await this.snapshotService.getImplementatorChurnList(id, startDate, endDate);
        return ApiResponse.success(c, data, "Implementator churn list retrieved successfully");
    }

    async salesChurn(c: Context) {
        const { month: monthQuery, year: yearQuery } = c.req.query();
        const id = c.req.param('id');

        if (!id) {
            return ApiResponse.error(c, "id is required", 400);
        }

        const { startDate, endDate } = this.periodHelper.getPeriodFromQuery(monthQuery, yearQuery);
        const data = await this.snapshotService.getSalesChurnList([id], startDate, endDate);
        return ApiResponse.success(c, data, "Sales churn list retrieved successfully");
    }

}