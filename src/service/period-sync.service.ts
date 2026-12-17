import { existsSync } from 'fs';
import * as path from 'path';
import { PeriodHelper } from '../helper/period';
import { BadRequestException, ConflictException } from '../helper/exception';
import { SyncJob, SyncRun, SyncRunRepository } from '../repository/sync-run.repository';
import { PeriodClosureService } from './period-closure.service';

const periodHelper = new PeriodHelper();
const JOBS: { job: SyncJob; file: string }[] = [
    { job: 'internal', file: 'internal-invoice.job.ts' },
    { job: 'resell', file: 'resell-invoice.job.ts' },
];

export interface PeriodSyncJobStatus {
    status: SyncRun['status'];
    triggeredBy: string;
    successCount: number;
    errorCount: number;
    message: string | null;
    startedAt: Date;
    finishedAt: Date | null;
}

export interface PeriodSyncStatus {
    year: number;
    month: number;
    running: boolean;
    /** Waktu sync berhasil terakhir untuk KEDUA job (yang lebih lama); null kalau salah satu belum pernah tercatat */
    lastSyncedAt: Date | null;
    jobs: Record<SyncJob, PeriodSyncJobStatus | null>;
}

/**
 * Tombol "Sync sekarang" di halaman Close Periode: menjalankan job sync internal lalu resell
 * untuk rentang satu periode (26-25), sama dengan menjalankan job manual dengan tanggal.
 * Job jalan sebagai proses terpisah (tidak menahan request), memakai kunci yang sama dengan cron.
 */
export class PeriodSyncService {
    private current: { year: number; month: number } | null = null;

    constructor(
        private readonly syncRunRepository: SyncRunRepository,
        private readonly periodClosureService: PeriodClosureService,
    ) {}

    private jobDir(): string {
        // API prod jalan dari dist/index.js; file job tetap di src/job (sama seperti yang dipakai cron)
        return process.env.SYNC_JOB_DIR || path.resolve(process.cwd(), 'src/job');
    }

    async status(year: number, month: number): Promise<PeriodSyncStatus> {
        const { startDate, endDate } = periodHelper.getStartAndEndDateForMonth(year, month);
        const runs = await this.syncRunRepository.latestCovering(startDate, endDate);

        const jobs = {} as Record<SyncJob, PeriodSyncJobStatus | null>;
        let lastSyncedAt: Date | null = null;
        let complete = true;
        for (const { job } of JOBS) {
            const latest = runs.find(run => run.job === job);
            jobs[job] = latest ? {
                status: latest.status,
                triggeredBy: latest.triggered_by,
                successCount: latest.success_count,
                errorCount: latest.error_count,
                message: latest.message,
                startedAt: latest.started_at,
                finishedAt: latest.finished_at,
            } : null;

            const lastSuccess = runs.find(run => run.job === job && run.status === 'success');
            if (!lastSuccess?.finished_at) complete = false;
            else if (!lastSyncedAt || lastSuccess.finished_at < lastSyncedAt) lastSyncedAt = lastSuccess.finished_at;
        }

        const manual = this.current?.year === year && this.current?.month === month;
        const running = manual || Object.values(jobs).some(job => job?.status === 'running');
        return { year, month, running, lastSyncedAt: complete ? lastSyncedAt : null, jobs };
    }

    /** Status sync untuk 12 periode terakhir (sama dengan daftar di halaman Close Periode). */
    async recentStatuses(count = 12): Promise<PeriodSyncStatus[]> {
        const { year, month } = periodHelper.getPeriodByDate(new Date());
        const result: PeriodSyncStatus[] = [];
        for (let i = 0; i < count; i++) {
            const index = year * 12 + (month - 1) - i;
            result.push(await this.status(Math.floor(index / 12), (index % 12) + 1));
        }
        return result;
    }

    async trigger(year: number, month: number, triggeredBy: string): Promise<void> {
        const { startDate, endDate } = periodHelper.getStartAndEndDateForMonth(year, month);
        const today = new Date().toLocaleDateString('en-CA');
        if (startDate > today) throw new BadRequestException('Periode ini belum dimulai');

        const closed = await this.periodClosureService.closedPeriodsInRange(startDate, endDate);
        if (closed.length > 0) throw new BadRequestException('Periode sudah di-close. Buka dulu periodenya untuk sync ulang.');

        if (this.current) {
            throw new ConflictException(`Sync periode ${String(this.current.month).padStart(2, '0')}-${this.current.year} masih berjalan`);
        }

        const dir = this.jobDir();
        for (const { file } of JOBS) {
            if (!existsSync(path.join(dir, file))) throw new BadRequestException(`File job sync tidak ditemukan: ${path.join(dir, file)}`);
        }

        this.current = { year, month };
        void this.runJobs(dir, startDate, endDate, triggeredBy).finally(() => { this.current = null; });
    }

    private async runJobs(dir: string, startDate: string, endDate: string, triggeredBy: string): Promise<void> {
        for (const { job, file } of JOBS) {
            console.log(`[PERIOD SYNC] ${triggeredBy}: sync ${job} ${startDate} to ${endDate}`);
            try {
                const proc = Bun.spawn([process.execPath, path.join(dir, file), startDate, endDate], {
                    cwd: path.resolve(dir, '../..'),
                    env: { ...process.env, SYNC_TRIGGERED_BY: triggeredBy },
                    stdout: 'inherit',
                    stderr: 'inherit',
                });
                const code = await proc.exited;
                console.log(`[PERIOD SYNC] sync ${job} ${startDate} to ${endDate} selesai (exit ${code})`);
            } catch (error: any) {
                console.error(`[PERIOD SYNC ERROR] sync ${job}: ${error.message}`);
            }
        }
    }
}
