import { NisService } from '../service/nis.service';
import { NisRepository } from '../repository/nis.repository';
import { SnapshotService } from '../service/snapshot.service';
import { SnapshotRepository } from '../repository/snapshot.repository';
import { dashboardPool, nisPool } from '../config/database';
import { PeriodHelper } from '../helper/period';
import { PeriodClosureRepository } from '../repository/period-closure.repository';
import { PeriodClosureService } from '../service/period-closure.service';
import { SyncRunRepository } from '../repository/sync-run.repository';
import { format } from 'date-fns';
import { EmployeeRepository } from '../repository/employee.repository';

const nisRepository = new NisRepository(nisPool);
const nisService = new NisService(nisRepository);
const snapshotRepository = new SnapshotRepository(dashboardPool);
const snapshotService = new SnapshotService(snapshotRepository, nisService);
const periodHelper = new PeriodHelper();
const periodClosureService = new PeriodClosureService(new PeriodClosureRepository(dashboardPool));
const syncRunRepository = new SyncRunRepository(dashboardPool);
// Siapa yang menjalankan: 'cron' (default) atau email admin dari tombol Sync di halaman Close Periode
const triggeredBy = process.env.SYNC_TRIGGERED_BY || 'cron';
// Cron menunggu maksimal 30 menit kalau sync lain untuk job ini sedang jalan
const LOCK_WAIT_SECONDS = 1800;
const employeeRepository = new EmployeeRepository(dashboardPool);

// SE booster 15%: pelanggan internet bisnis (access_business) juga dihitung cross-sell, selain produk resell/digital.
// Hanya untuk pembayaran mulai periode Des 2026, supaya periode lama tidak berubah.
const INTERNET_BOOSTER_FROM = '2026-11-26';

function crossSellCount(row: any): number {
    const digital = Number(row.cross_sell_count) || 0;
    const paidDate = row.paid_date ? format(new Date(row.paid_date), 'yyyy-MM-dd') : '';
    const internet = paidDate >= INTERNET_BOOSTER_FROM ? Number(row.internet_business_count) || 0 : 0;
    return digital + internet;
}

async function syncInternalInvoices(startDate: string, endDate: string): Promise<{ successCount: number; errorCount: number; fatal: string | null }> {
    console.log('[SYNC] Starting internal invoice synchronization from NIS...');
    let successCount = 0;
    let errorCount = 0;

    try {
        console.log(`[SYNC] Fetching internal invoices from ${startDate} to ${endDate}...`);
        const rows = await nisService.getInternalByDateRange(startDate, endDate);
        // Hapus snapshot lama baru setelah data NIS berhasil diambil, supaya kalau koneksi NIS gagal
        // data periode tidak kosong (snapshot is_adjust = 1 tidak ikut dihapus)
        console.log(`[SYNC] Deleting existing internal invoices from ${startDate} to ${endDate}...`);
        await snapshotService.deleteSnapshotByDateRangeAndType(startDate, endDate, 'internal');
        console.log(`[SYNC] Found ${rows.length} internal invoices.`);


        for (const row of rows) {
            try {
                // Selisih bulan dari aktivasi ke awal periode invoice

                let activationMonthDiff = -1;
                if (row.activation_date && row.period_start) {
                    const activationDate = new Date(row.activation_date);
                    const startStr = String(row.period_start);
                    const startYear = Number(startStr.slice(0, 4));
                    const startMonth = Number(startStr.slice(4, 6));

                    if (Number.isFinite(startYear) && Number.isFinite(startMonth)) {
                        activationMonthDiff = (startYear - activationDate.getFullYear()) * 12 +
                            (startMonth - (activationDate.getMonth() + 1));
                    }
                }

                let isUnderContract = false;
                if (Number(row.invoice_type) > 0 && row.contract_until && row.period_start) {
                    const contractDate = new Date(row.contract_until);
                    if (!isNaN(contractDate.getTime())) {
                        const contractYear = contractDate.getFullYear();
                        const contractMonth = (contractDate.getMonth() + 1).toString().padStart(2, '0');
                        const contractEndPeriod = Number(`${contractYear}${contractMonth}`);
                        
                        const startContract = Number(String(row.period_start).slice(0, 6));

                        if (startContract >= contractEndPeriod) {
                            isUnderContract = true;
                        }
                    }
                }

                let status = 'recurring';
                if (row.is_add_account === 1) {
                    status = 'add';
                } else if (row.service_group_id === 'NW' && /\btermin\b(?!\w)/i.test(row.description || '')) {
                    status = 'termin';
                } else if (row.service_group_id === 'NW' && /\bsetup\b(?!\w)/i.test(row.description || '')) {
                    status = 'setup';
                } else if (row.new_subscription > 0 && row.is_upgrade === 0 && row.is_prorate === 0) {
                    status = 'new';
                } else if (row.is_upgrade === 1 && row.is_prorate === 0) {
                    status = 'upgrade';
                } else if (row.is_prorate === 1 && row.is_upgrade === 0) {
                    status = 'prorate';
                } else if (Number(row.invoice_type) > 0) {
                    status = (!isUnderContract && row.service_group_id === 'NW') ? 'termin' : 'recurring';
                } else if (!isUnderContract && activationMonthDiff > 0) {
                    status = 'recurring';
                } else if (row.is_upgrade === 0 && row.is_prorate === 0 && row.new_subscription === 0) {
                    status = 'recurring';
                }

                let monthPeriod = row.month;
                if (row.service_group_id === 'NW' && row.month > 12) {
                    monthPeriod = 12;
                }

                await snapshotService.insertSnapshot({
                    ai: row.ai,
                    invoice_number: row.invoice_number,
                    sequence_number: row.sequence_number,
                    paid_date: row.paid_date,
                    subscription: row.subscription,
                    status: status as any,
                    month_period: monthPeriod,
                    total_account: row.total_account,
                    customer_id: row.customer_id,
                    customer_service_id: row.customer_service_id,
                    customer_company: row.customer_company,
                    contract_until_date: row.contract_until,
                    service_group_id: row.service_group_id,
                    service_id: row.service_id,
                    service_name: row.service_name,
                    service_type: 'internal',
                    cross_sell_count: crossSellCount(row),
                    sales_id: row.sales_id,
                    manager_sales_id: row.sales_manager_id,
                    implementator_id: row.implementator_id,
                    modal: null
                });
                successCount++;
            } catch (err: any) {
                console.error(`[SYNC ERROR] Failed to insert snapshot for AI ${row.ai}: ${err.message}`);
                errorCount++;
            }
        }

        console.log(`[SYNC] Completed! Success: ${successCount}, Errors: ${errorCount}`);
        return { successCount, errorCount, fatal: null };

    } catch (error: any) {
        console.error(`[SYNC FATAL ERROR] Synchronization failed: ${error.message}`);
        return { successCount, errorCount, fatal: String(error.message) };
    }
}

/** Sync satu rentang dengan kunci per job (tidak bentrok dengan cron / tombol Sync) dan dicatat di sync_runs. */
async function syncWithLock(startDate: string, endDate: string): Promise<boolean> {
    const { acquired, result } = await syncRunRepository.withLock('internal', LOCK_WAIT_SECONDS, async () => {
        const runId = await syncRunRepository.start('internal', startDate, endDate, triggeredBy);
        const outcome = await syncInternalInvoices(startDate, endDate);
        await syncRunRepository.finish(runId, outcome.fatal ? 'failed' : 'success', outcome.successCount, outcome.errorCount, outcome.fatal);
        return !outcome.fatal;
    });
    if (!acquired) console.error(`[SYNC] Skip ${startDate} to ${endDate}: sync internal lain masih berjalan`);
    return acquired && !!result;
}

/**
 * Implementator yang baru diisi di NIS setelah periode invoice-nya tutup: komisi implementatornya
 * dialihkan ke periode berjalan (implementator_period_date = hari ini), bukan ke periode yang sudah tutup.
 * Komisi sales/manager tetap di periode paid_date. Dijalankan sebelum sync supaya re-sync periode
 * sebelumnya (tanggal 26-31) tidak keburu mengisi implementator ke periode lama.
 */
async function carryOverLateImplementators() {
    const previous = periodHelper.getStartAndEndDateForPreviousMonth();
    const today = format(new Date(), 'yyyy-MM-dd');

    try {
        const rows = await snapshotRepository.getSnapshotsWithoutImplementator(previous.startDate, previous.endDate);
        if (rows.length === 0) return;

        const customerIds = Array.from(new Set(rows.map(row => row.customer_id).filter(Boolean))) as string[];
        const surveyors = await nisService.getSurveyorByCustomerIds(customerIds);
        const surveyorByCustomer = new Map(surveyors.map(row => [row.customer_id, row.implementator_id]));

        let movedCount = 0;
        for (const row of rows) {
            const implementatorId = surveyorByCustomer.get(row.customer_id);
            if (!implementatorId) continue;

            await snapshotRepository.carryOverImplementator(row.ai, implementatorId, today);
            console.log(`[CARRY OVER] AI ${row.ai}: implementator ${implementatorId} dialihkan ke periode ${today}`);
            movedCount++;
        }

        console.log(`[CARRY OVER] ${movedCount} of ${rows.length} invoices without implementator from ${previous.startDate} to ${previous.endDate} moved.`);
    } catch (error: any) {
        console.error(`[CARRY OVER ERROR] ${error.message}`);
    }
}

// Halaman manager (SM) membaca tim dari employee_manager_snapshots per periode.
// Pastikan periode berjalan sudah ter-mapping, supaya tim tidak kosong setelah cut off tanggal 26.
async function ensureManagerMappingForCurrentPeriod() {
    try {
        const { year, month } = periodHelper.getPeriodByDate(new Date());
        const staff = (await employeeRepository.getActiveEmployees()).filter(emp => emp.manager_id != null);
        let inserted = 0;
        for (const emp of staff) {
            if (await employeeRepository.insertManagerMappingIfMissing(emp.id, emp.manager_id, year, month)) inserted++;
        }
        if (inserted > 0) console.log(`[SYNC] Manager mapping ${year}-${month}: ${inserted} baris baru`);
    } catch (err: any) {
        console.error(`[SYNC ERROR] Manager mapping gagal: ${err.message}`);
    }
}

async function main() {
    // Tanpa argumen: periode berjalan, ditambah periode sebelumnya mulai tanggal 26
    const periods = process.argv[2]
        ? [{ startDate: process.argv[2], endDate: process.argv[3] || periodHelper.getStartAndEndDateForCurrentMonth().endDate }]
        : periodHelper.getPeriodsToSync();

    if (!process.argv[2]) {
        await ensureManagerMappingForCurrentPeriod();
        await carryOverLateImplementators();
    }

    let failed = false;
    for (const { startDate, endDate } of periods) {
        // Periode yang sudah di-close (period_closures) tidak di-sync ulang, supaya datanya tidak berubah
        const closed = await periodClosureService.closedPeriodsInRange(startDate, endDate);
        if (closed.length > 0) {
            console.log(`[SYNC] Skip ${startDate} to ${endDate}: periode ${closed.join(', ')} sudah di-close`);
            continue;
        }
        if (!(await syncWithLock(startDate, endDate))) failed = true;
    }

    process.exit(failed ? 1 : 0);
}

main();
