import { Pool } from 'mysql2/promise';
import { SnapshotData, ISnapshotRepository, SnapshotListFilters, SnapshotUpdateData } from '../interface/snapshot.interface';

/** Kunci periode komisi (26-25) dari sebuah tanggal: tanggal >= 26 ikut bulan berikutnya. */
const periodKey = (column: string) => `DATE_FORMAT(IF(DAY(${column}) >= 26, ${column} + INTERVAL 7 DAY, ${column}), '%Y-%m')`;

/**
 * 1 jika sales baris ini punya minimal satu new/termin internal dengan cross-sell di periode yang sama.
 * SE: rate booster 15% berlaku untuk seluruh New Service sales itu di periode tersebut.
 */
const PERIOD_BOOSTER_SQL = `EXISTS (
                    SELECT 1 FROM snapshots pb
                    WHERE pb.sales_id = s.sales_id
                      AND pb.service_type = 'internal'
                      AND pb.status IN ('new', 'termin')
                      AND pb.cross_sell_count > 0
                      AND ${periodKey('pb.paid_date')} = ${periodKey('s.paid_date')}
                )`;

export class SnapshotRepository implements ISnapshotRepository {
    constructor(private readonly dbPool: Pool) {}

    private buildSnapshotFilter(filters: SnapshotListFilters): { where: string; params: any[] } {
        const conditions: string[] = [];
        const params: any[] = [];

        if (filters.status) {
            conditions.push('s.status = ?');
            params.push(filters.status);
        }
        if (filters.serviceType) {
            conditions.push('s.service_type = ?');
            params.push(filters.serviceType);
        }
        if (filters.salesId) {
            conditions.push('s.sales_id = ?');
            params.push(filters.salesId);
        }
        if (filters.search) {
            conditions.push('(s.customer_company LIKE ? OR s.customer_id LIKE ? OR s.invoice_number LIKE ? OR s.service_name LIKE ?)');
            const like = `%${filters.search}%`;
            params.push(like, like, like, like);
        }
        if (filters.startDate && filters.endDate) {
            conditions.push('s.paid_date BETWEEN ? AND ?');
            params.push(filters.startDate, filters.endDate);
        }

        const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        return { where, params };
    }

    async getSnapshots(filters: SnapshotListFilters): Promise<any[]> {
        const { where, params } = this.buildSnapshotFilter(filters);
        const offset = (filters.page - 1) * filters.limit;

        const query = `
            SELECT
                s.*,
                ${PERIOD_BOOSTER_SQL} AS period_booster,
                se.name AS sales_name,
                se.photo_profile AS sales_photo,
                ie.name AS implementator_name,
                ie.photo_profile AS implementator_photo,
                r.referrer_id,
                r.note AS referral_note,
                re.name AS referrer_name
            FROM snapshots s
            LEFT JOIN employees se ON s.sales_id = se.employee_id
            LEFT JOIN employees ie ON s.implementator_id = ie.employee_id
            LEFT JOIN referrals r ON r.ai = s.ai
            LEFT JOIN employees re ON re.employee_id = r.referrer_id
            ${where}
            ORDER BY s.paid_date DESC, s.ai DESC
            LIMIT ? OFFSET ?
        `;

        const [rows] = await this.dbPool.query(query, [...params, filters.limit, offset]);
        return rows as any[];
    }

    async getResellNewServiceIdsInRange(startDate: string, endDate: string): Promise<any[]> {
        const query = `
            SELECT DISTINCT customer_service_id
            FROM snapshots
            WHERE service_type = 'resell'
              AND status = 'new'
              AND customer_service_id IS NOT NULL
              AND paid_date BETWEEN ? AND ?
        `;
        const [rows] = await this.dbPool.query(query, [startDate, endDate]);
        return rows as any[];
    }

    /** Invoice internal new/termin yang terhitung cross-sell (komisi 15%) di periode, semua sales. */
    async getInternalCrossSellInvoice(startDate: string, endDate: string): Promise<any[]> {
        const query = `
            SELECT s.*, e.email AS sales_email
            FROM snapshots s
            LEFT JOIN employees e ON e.employee_id = s.sales_id
            WHERE s.service_type = 'internal'
              AND s.status IN ('new', 'termin')
              AND s.cross_sell_count > 0
              AND s.paid_date BETWEEN ? AND ?
            ORDER BY s.paid_date, s.ai
        `;
        const [rows] = await this.dbPool.query(query, [startDate, endDate]);
        return rows as any[];
    }

    /**
     * Invoice yang pemberi lead-nya referrerId dengan paid_date di periode (semua status; kelayakan
     * dicek di service). Baris snapshot di-join lewat ai, jadi tetap terhubung walau di-sync ulang.
     */
    async getReferralInvoice(referrerId: string, startDate: string, endDate: string): Promise<any[]> {
        const query = `
            SELECT s.*, r.referrer_id, r.note AS referral_note, se.name AS sales_name
            FROM referrals r
            INNER JOIN snapshots s ON s.ai = r.ai
            LEFT JOIN employees se ON se.employee_id = s.sales_id
            WHERE r.referrer_id = ?
              AND s.paid_date BETWEEN ? AND ?
            ORDER BY s.paid_date, s.ai
        `;
        const [rows] = await this.dbPool.query(query, [referrerId, startDate, endDate]);
        return rows as any[];
    }

    async getSnapshotByAi(ai: number): Promise<any | null> {
        const [rows] = await this.dbPool.query(`SELECT * FROM snapshots WHERE ai = ?`, [ai]);
        return (rows as any[])[0] ?? null;
    }

    async getEmployeeByEmployeeId(employeeId: string): Promise<any | null> {
        const [rows] = await this.dbPool.query(`SELECT * FROM employees WHERE employee_id = ?`, [employeeId]);
        return (rows as any[])[0] ?? null;
    }

    /** Referral lain (ai berbeda) untuk customer yang sama: satu customer hanya boleh satu pemberi lead. */
    async findOtherReferralForCustomer(customerId: string, ai: number): Promise<any | null> {
        const query = `
            SELECT r.ai, r.referrer_id, s.invoice_number
            FROM referrals r
            INNER JOIN snapshots s ON s.ai = r.ai
            WHERE s.customer_id = ? AND r.ai <> ?
            LIMIT 1
        `;
        const [rows] = await this.dbPool.query(query, [customerId, ai]);
        return (rows as any[])[0] ?? null;
    }

    async upsertReferral(ai: number, referrerId: string, note: string | null, createdBy: string): Promise<any> {
        const query = `
            INSERT INTO referrals (ai, referrer_id, note, created_by)
            VALUES (?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE referrer_id = VALUES(referrer_id), note = VALUES(note), created_by = VALUES(created_by)
        `;
        const [result] = await this.dbPool.query(query, [ai, referrerId, note, createdBy]);
        return result;
    }

    async deleteReferral(ai: number): Promise<any> {
        const [result] = await this.dbPool.query(`DELETE FROM referrals WHERE ai = ?`, [ai]);
        return result;
    }

    /**
     * Invoice training yang trainerId ikut membawakan, paid_date di periode (semua status; kelayakan dicek di service).
     * trainer_count = jumlah trainer invoice itu (komisi dibagi rata).
     */
    async getTrainingInvoice(trainerId: string, startDate: string, endDate: string): Promise<any[]> {
        const query = `
            SELECT s.*, t.accommodation, t.note AS training_note, se.name AS sales_name,
                (SELECT COUNT(*) FROM training_trainers x WHERE x.ai = t.ai) AS trainer_count
            FROM training_trainers tt
            INNER JOIN trainings t ON t.ai = tt.ai
            INNER JOIN snapshots s ON s.ai = tt.ai
            LEFT JOIN employees se ON se.employee_id = s.sales_id
            WHERE tt.trainer_id = ?
              AND s.paid_date BETWEEN ? AND ?
            ORDER BY s.paid_date, s.ai
        `;
        const [rows] = await this.dbPool.query(query, [trainerId, startDate, endDate]);
        return rows as any[];
    }

    /** Data training (akomodasi, catatan, trainer) untuk sekumpulan ai, dipakai daftar /invoice. */
    async getTrainingsByAis(ais: number[]): Promise<any[]> {
        if (ais.length === 0) return [];
        const query = `
            SELECT t.ai, t.accommodation, t.note, tt.trainer_id, e.name AS trainer_name
            FROM trainings t
            LEFT JOIN training_trainers tt ON tt.ai = t.ai
            LEFT JOIN employees e ON e.employee_id = tt.trainer_id
            WHERE t.ai IN (?)
            ORDER BY t.ai, e.name
        `;
        const [rows] = await this.dbPool.query(query, [ais]);
        return rows as any[];
    }

    /** Simpan/ganti data training satu invoice beserta seluruh trainer-nya (atomic). */
    async upsertTraining(ai: number, trainerIds: string[], accommodation: number, note: string | null, createdBy: string): Promise<void> {
        const conn = await this.dbPool.getConnection();
        try {
            await conn.beginTransaction();
            await conn.query(
                `INSERT INTO trainings (ai, accommodation, note, created_by)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE accommodation = VALUES(accommodation), note = VALUES(note), created_by = VALUES(created_by)`,
                [ai, accommodation, note, createdBy]
            );
            await conn.query(`DELETE FROM training_trainers WHERE ai = ?`, [ai]);
            await conn.query(
                `INSERT INTO training_trainers (ai, trainer_id) VALUES ?`,
                [trainerIds.map(id => [ai, id])]
            );
            await conn.commit();
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
    }

    async deleteTraining(ai: number): Promise<void> {
        const conn = await this.dbPool.getConnection();
        try {
            await conn.beginTransaction();
            await conn.query(`DELETE FROM training_trainers WHERE ai = ?`, [ai]);
            await conn.query(`DELETE FROM trainings WHERE ai = ?`, [ai]);
            await conn.commit();
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
    }

    /** Kandidat trainer: semua karyawan aktif di Salesboard (SE: siapa pun karyawan internal, termasuk AM). */
    async getTrainerCandidates(): Promise<any[]> {
        const query = `
            SELECT employee_id, name, photo_profile, job_position
            FROM employees
            WHERE deactivated_at IS NULL
            ORDER BY name
        `;
        const [rows] = await this.dbPool.query(query);
        return rows as any[];
    }

    /** Account Manager aktif, kandidat pemberi lead. */
    async getReferrerCandidates(): Promise<any[]> {
        const query = `
            SELECT employee_id, name, photo_profile
            FROM employees
            WHERE job_position = 'Account Manager' AND deactivated_at IS NULL
            ORDER BY name
        `;
        const [rows] = await this.dbPool.query(query);
        return rows as any[];
    }

    async getEmployeeEmails(employeeIds: string[]): Promise<any[]> {
        if (employeeIds.length === 0) return [];
        const [rows] = await this.dbPool.query(
            `SELECT employee_id, email FROM employees WHERE employee_id IN (?)`, [employeeIds]
        );
        return rows as any[];
    }

    async getAccountManagers(): Promise<any[]> {
        const query = `
            SELECT DISTINCT
                s.sales_id       AS employee_id,
                e.name           AS name,
                e.photo_profile  AS photo_profile
            FROM snapshots s
            INNER JOIN employees e ON s.sales_id = e.employee_id
            WHERE s.sales_id IS NOT NULL
            ORDER BY e.name ASC
        `;
        const [rows] = await this.dbPool.query(query);
        return rows as any[];
    }

    async countSnapshots(filters: SnapshotListFilters): Promise<number> {
        const { where, params } = this.buildSnapshotFilter(filters);
        const query = `SELECT COUNT(*) AS total FROM snapshots s ${where}`;
        const [rows] = await this.dbPool.query(query, params);
        const data = rows as any[];
        return data.length > 0 ? Number(data[0].total) : 0;
    }

    async getInternalInvoice(salesId: string, startDate: string, endDate: string): Promise<any[]> {
        const query = `
            SELECT 
                s.*,
                ${PERIOD_BOOSTER_SQL} AS period_booster,
                e.name AS implementator_name,
                e.photo_profile AS implementator_photo_profile
            FROM snapshots s
            LEFT JOIN employees e ON s.implementator_id = e.employee_id
            WHERE s.sales_id = ?
              AND s.paid_date BETWEEN ? AND ?
              AND s.service_type = 'internal'
              AND s.status != 'setup'
        `;
        const [rows] = await this.dbPool.query(query, [salesId, startDate, endDate]);
        return rows as any[];
    }

    async getSnapshotByImplementator(implementatorId: string, startDate: string, endDate: string): Promise<any[]> {
        const query = `
            SELECT 
                s.*,
                e.name                  AS sales_name,
                e.employee_id           AS sales_id,
                e.photo_profile         AS sales_photo
            FROM snapshots s
            LEFT JOIN employees e
                ON s.sales_id = e.employee_id
            WHERE s.implementator_id = ?
              AND COALESCE(s.implementator_period_date, s.paid_date) BETWEEN ? AND ?
              AND s.service_group_id = 'NW'
            GROUP BY s.ai
        `;
        const [rows] = await this.dbPool.query(query, [implementatorId, startDate, endDate]);
        return rows as any[];
    }

    async getResellInvoice(salesId: string, startDate: string, endDate: string): Promise<any[]> {
        const query = `
            SELECT s.*
            FROM snapshots s
            WHERE s.sales_id = ?
              AND s.paid_date BETWEEN ? AND ?
              AND s.service_type = 'resell'
              AND s.status != 'setup'
        `;
        const [rows] = await this.dbPool.query(query, [salesId, startDate, endDate]);
        return rows as any[];
    }

    async deleteSnapshotByDateRangeAndType(startDate: string, endDate: string, serviceType: 'internal' | 'resell'): Promise<any> {
        const query = `
            DELETE FROM snapshots
            WHERE service_type = ? AND paid_date BETWEEN ? AND ?
              AND is_adjust = false
              AND implementator_period_date IS NULL
        `;
        const [result] = await this.dbPool.query(query, [serviceType, startDate, endDate]);
        return result;
    }

    async insertSnapshot(data: SnapshotData): Promise<any> {
        const query = `
            INSERT INTO snapshots (
                ai, invoice_number, sequence_number, paid_date, subscription,
                status, month_period, total_account, customer_id, customer_service_id,
                customer_company, contract_until_date, service_group_id, service_id,
                service_name, service_type, cross_sell_count, sales_id, manager_sales_id, implementator_id, modal
            ) VALUES (
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?
            ) ON DUPLICATE KEY UPDATE
                invoice_number = IF(is_adjust, invoice_number, VALUES(invoice_number)),
                sequence_number = IF(is_adjust, sequence_number, VALUES(sequence_number)),
                paid_date = IF(is_adjust, paid_date, VALUES(paid_date)),
                subscription = IF(is_adjust, subscription, VALUES(subscription)),
                status = IF(is_adjust, status, VALUES(status)),
                month_period = IF(is_adjust, month_period, VALUES(month_period)),
                total_account = IF(is_adjust, total_account, VALUES(total_account)),
                customer_id = IF(is_adjust, customer_id, VALUES(customer_id)),
                customer_service_id = IF(is_adjust, customer_service_id, VALUES(customer_service_id)),
                customer_company = IF(is_adjust, customer_company, VALUES(customer_company)),
                contract_until_date = IF(is_adjust, contract_until_date, VALUES(contract_until_date)),
                service_group_id = IF(is_adjust, service_group_id, VALUES(service_group_id)),
                service_id = IF(is_adjust, service_id, VALUES(service_id)),
                service_name = IF(is_adjust, service_name, VALUES(service_name)),
                service_type = IF(is_adjust, service_type, VALUES(service_type)),
                cross_sell_count = IF(is_adjust, cross_sell_count, VALUES(cross_sell_count)),
                sales_id = IF(is_adjust, sales_id, VALUES(sales_id)),
                manager_sales_id = IF(is_adjust, manager_sales_id, VALUES(manager_sales_id)),
                implementator_id = IF(is_adjust OR implementator_period_date IS NOT NULL, implementator_id, VALUES(implementator_id)),
                modal = IF(is_adjust, modal, VALUES(modal))
        `;

        const values = [
            data.ai,
            data.invoice_number,
            data.sequence_number,
            data.paid_date,
            data.subscription,
            data.status,
            data.month_period,
            data.total_account,
            data.customer_id,
            data.customer_service_id,
            data.customer_company,
            data.contract_until_date,
            data.service_group_id,
            data.service_id,
            data.service_name,
            data.service_type,
            data.cross_sell_count,
            data.sales_id,
            data.manager_sales_id,
            data.implementator_id,
            data.modal
        ];

        const [result] = await this.dbPool.query(query, values);
        return result;
    }

    async updateSnapshot(ai: number, data: SnapshotUpdateData): Promise<any> {
        const editableFields: (keyof SnapshotUpdateData)[] = [
            'subscription', 'status', 'month_period', 'total_account',
            'customer_id', 'customer_service_id', 'customer_company', 'contract_until_date',
            'service_group_id', 'service_id', 'service_name', 'service_type',
            'cross_sell_count', 'sales_id', 'manager_sales_id', 'implementator_id', 'modal',
            'base_commission', 'mrc_override', 'implementator_period_date'
        ];

        const setClauses: string[] = [];
        const values: any[] = [];

        for (const field of editableFields) {
            if (field in data) {
                setClauses.push(`${field} = ?`);
                values.push(data[field]);
            }
        }

        if (setClauses.length === 0) {
            return null;
        }

        setClauses.push('is_adjust = true');

        const query = `UPDATE snapshots SET ${setClauses.join(', ')} WHERE ai = ?`;
        values.push(ai);

        const [result] = await this.dbPool.query(query, values);
        return result;
    }

    /**
     * Baris NW di rentang tanggal yang implementatornya masih kosong dan belum pernah dialihkan.
     */
    async getSnapshotsWithoutImplementator(startDate: string, endDate: string): Promise<any[]> {
        const query = `
            SELECT ai, customer_id
            FROM snapshots
            WHERE paid_date BETWEEN ? AND ?
              AND service_group_id = 'NW'
              AND (implementator_id IS NULL OR implementator_id = '')
              AND implementator_period_date IS NULL
        `;
        const [rows] = await this.dbPool.query(query, [startDate, endDate]);
        return rows as any[];
    }

    /**
     * Isi implementator yang terlambat diisi di NIS dan alihkan komisinya ke periode periodDate.
     * Baris dengan implementator_period_date tidak dihapus/ditimpa implementatornya oleh sync.
     */
    async carryOverImplementator(ai: number, implementatorId: string, periodDate: string): Promise<any> {
        const query = `
            UPDATE snapshots
            SET implementator_id = ?, implementator_period_date = ?
            WHERE ai = ?
              AND (implementator_id IS NULL OR implementator_id = '')
              AND implementator_period_date IS NULL
        `;
        const [result] = await this.dbPool.query(query, [implementatorId, periodDate, ai]);
        return result;
    }

    async getSnapshotByManager(managerId: string, startDate: string, endDate: string): Promise<any[]> {
        const query = `
            SELECT
                s.*,
                e.name AS sales_name,
                e.photo_profile AS sales_photo
            FROM snapshots s
            LEFT JOIN employees e ON s.sales_id = e.employee_id
            WHERE s.manager_sales_id = ?
              AND s.paid_date BETWEEN ? AND ?
        `;
        const [rows] = await this.dbPool.query(query, [managerId, startDate, endDate]);
        return rows as any[];
    }
}
