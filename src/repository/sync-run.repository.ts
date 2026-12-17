import { Pool, RowDataPacket, ResultSetHeader } from 'mysql2/promise';

export type SyncJob = 'internal' | 'resell';

export interface SyncRun {
    id: number;
    job: SyncJob;
    start_date: string;
    end_date: string;
    triggered_by: string;
    status: 'running' | 'success' | 'failed';
    success_count: number;
    error_count: number;
    message: string | null;
    started_at: Date;
    finished_at: Date | null;
}

// Baris 'running' yang lebih tua dari ini dianggap mati (proses terhenti tanpa sempat mencatat selesai)
export const SYNC_STALE_MINUTES = 120;

const isMissingTable = (error: any) => error?.code === 'ER_NO_SUCH_TABLE';

/**
 * Catatan setiap run job sync invoice (cron maupun tombol Sync di halaman Close Periode).
 * Kalau tabel sync_runs belum dibuat (lihat table.sql), pencatatan dilewati tanpa error
 * supaya cron tetap jalan.
 */
export class SyncRunRepository {
    constructor(private readonly dbPool: Pool) {}

    async start(job: SyncJob, startDate: string, endDate: string, triggeredBy: string): Promise<number | null> {
        try {
            const [result] = await this.dbPool.query<ResultSetHeader>(
                `INSERT INTO sync_runs (job, start_date, end_date, triggered_by, status) VALUES (?, ?, ?, ?, 'running')`,
                [job, startDate, endDate, triggeredBy]
            );
            return result.insertId;
        } catch (error: any) {
            if (isMissingTable(error)) return null;
            throw error;
        }
    }

    async finish(id: number | null, status: 'success' | 'failed', successCount: number, errorCount: number, message: string | null): Promise<void> {
        if (id == null) return;
        await this.dbPool.query(
            `UPDATE sync_runs SET status = ?, success_count = ?, error_count = ?, message = ?, finished_at = NOW() WHERE id = ?`,
            [status, successCount, errorCount, message ? message.slice(0, 255) : null, id]
        );
        // Simpan riwayat 90 hari saja (cron menulis beberapa baris per jam)
        await this.dbPool.query(`DELETE FROM sync_runs WHERE started_at < NOW() - INTERVAL 90 DAY`);
    }

    /** Run terakhir per job (selesai maupun masih jalan) yang mencakup seluruh rentang periode. */
    async latestCovering(startDate: string, endDate: string): Promise<SyncRun[]> {
        try {
            const [rows] = await this.dbPool.query<RowDataPacket[]>(
                `SELECT id, job, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date,
                        triggered_by, status, success_count, error_count, message, started_at, finished_at
                   FROM sync_runs
                  WHERE start_date <= ? AND end_date >= ?
                    AND (status <> 'running' OR started_at >= NOW() - INTERVAL ${SYNC_STALE_MINUTES} MINUTE)
                  ORDER BY started_at DESC
                  LIMIT 20`,
                [startDate, endDate]
            );
            return rows as SyncRun[];
        } catch (error: any) {
            if (isMissingTable(error)) return [];
            throw error;
        }
    }

    /**
     * Kunci per job (MySQL GET_LOCK) supaya cron dan tombol Sync tidak menghapus / mengisi ulang
     * snapshot yang sama bersamaan. Menunggu sampai waitSeconds; kalau tetap terkunci, fn tidak dijalankan.
     */
    async withLock<T>(job: SyncJob, waitSeconds: number, fn: () => Promise<T>): Promise<{ acquired: boolean; result?: T }> {
        const conn = await this.dbPool.getConnection();
        const name = `salesboard_sync_${job}`;
        try {
            const [rows] = await conn.query<RowDataPacket[]>(`SELECT GET_LOCK(?, ?) AS got`, [name, waitSeconds]);
            if (Number(rows[0]?.got) !== 1) return { acquired: false };
            try {
                return { acquired: true, result: await fn() };
            } finally {
                await conn.query(`SELECT RELEASE_LOCK(?)`, [name]);
            }
        } finally {
            conn.release();
        }
    }
}
