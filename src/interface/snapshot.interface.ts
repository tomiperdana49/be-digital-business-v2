export interface SnapshotData {
    ai: number;
    invoice_number: number | null;
    sequence_number: number | null;
    paid_date: Date | string | null;
    subscription: number | null;
    status: 'new' | 'upgrade' | 'termin' | 'recurring' | 'prorate' | 'add' | 'setup';
    month_period: number | null;
    total_account: number | null;
    customer_id: string | null;
    customer_service_id: number | null;
    customer_company: string | null;
    contract_until_date: Date | string | null;
    service_group_id: string | null;
    service_id: string | null;
    service_name: string | null;
    service_type: 'internal' | 'resell';
    cross_sell_count: number;
    sales_id: string | null;
    manager_sales_id: string | null;
    implementator_id: string | null;
    modal: number | null;
    // Diisi manual lewat edit /invoice saja (job sync tidak pernah mengisi/mengubah ini).
    // Kalau terisi, dipakai sebagai basis nominal komisi menggantikan subscription.
    base_commission?: number | null;
    // Diisi manual lewat edit /invoice saja. Kalau terisi, dipakai sebagai MRC menggantikan hasil hitung.
    mrc_override?: number | null;
    // Diisi manual lewat edit /invoice saja. Kalau terisi, komisi implementator dihitung di periode
    // tanggal ini (bukan paid_date), misal implementator baru diisi setelah periode aslinya tutup.
    // Komisi sales/manager & reward tetap ikut paid_date.
    implementator_period_date?: Date | string | null;
}

export type SnapshotUpdateData = Partial<Omit<SnapshotData, 'ai'>>;

export interface SnapshotListFilters {
    search?: string;
    status?: string;
    serviceType?: 'internal' | 'resell';
    salesId?: string;
    startDate?: string;
    endDate?: string;
    page: number;
    limit: number;
}

export interface ISnapshotRepository {
    getInternalInvoice(salesId: string, startDate: string, endDate: string): Promise<any[]>;
    getResellInvoice(salesId: string, startDate: string, endDate: string): Promise<any[]>;
    getSnapshotByImplementator(implementatorId: string, startDate: string, endDate: string): Promise<any[]>;
    getSnapshots(filters: SnapshotListFilters): Promise<any[]>;
    countSnapshots(filters: SnapshotListFilters): Promise<number>;
    getResellNewServiceIdsInRange(startDate: string, endDate: string): Promise<any[]>;
    getInternalCrossSellInvoice(startDate: string, endDate: string): Promise<any[]>;
    getEmployeeEmails(employeeIds: string[]): Promise<any[]>;
    getAccountManagers(): Promise<any[]>;
    deleteSnapshotByDateRangeAndType(startDate: string, endDate: string, serviceType: 'internal' | 'resell'): Promise<any>;
    insertSnapshot(data: SnapshotData): Promise<any>;
    updateSnapshot(ai: number, data: SnapshotUpdateData): Promise<any>;
    getSnapshotsWithoutImplementator(startDate: string, endDate: string): Promise<any[]>;
    carryOverImplementator(ai: number, implementatorId: string, periodDate: string): Promise<any>;
    getReferralInvoice(referrerId: string, startDate: string, endDate: string): Promise<any[]>;
    getSnapshotByAi(ai: number): Promise<any | null>;
    getEmployeeByEmployeeId(employeeId: string): Promise<any | null>;
    findOtherReferralForCustomer(customerId: string, ai: number): Promise<any | null>;
    upsertReferral(ai: number, referrerId: string, note: string | null, createdBy: string): Promise<any>;
    deleteReferral(ai: number): Promise<any>;
    getReferrerCandidates(): Promise<any[]>;
    getTrainingInvoice(trainerId: string, startDate: string, endDate: string): Promise<any[]>;
    getTrainingsByAis(ais: number[]): Promise<any[]>;
    upsertTraining(ai: number, trainerIds: string[], accommodation: number, note: string | null, createdBy: string): Promise<void>;
    deleteTraining(ai: number): Promise<void>;
    getTrainerCandidates(): Promise<any[]>;
}

/** Deal training untuk trainer: invoice training berbayar (status setup) yang dibawakan orang ini. */
export interface TrainingDeal extends SalesDeal {
    sellerEmployeeId: string | null;
    sellerName: string | null;
    accommodation: number;
    commissionBase: number;
    trainerCount: number;
    commissionPercentage: number;
    commission: number;
    eligible: boolean;
    note: string | null;
}

export interface SalesTraining {
    value: number;
    count: number;
    deals: TrainingDeal[];
}

/** Deal referral untuk pemberi lead: invoice registrasi pertama yang lead-nya dari orang ini. */
export interface ReferralDeal extends SalesDeal {
    sellerEmployeeId: string | null;
    sellerName: string | null;
    commissionPercentage: number;
    commission: number;
    eligible: boolean;
    note: string | null;
}

export interface SalesReferral {
    value: number;
    count: number;
    deals: ReferralDeal[];
}

export interface SalesDeal {
    ai: number;
    invoiceNo: string | null;
    crmOpportunityId: null;
    invoiceDate: string | null;
    paidDate: string | null;
    customerId: string | null;
    customerName: string | null;
    productName: string | null;
    productLine: 'internal' | 'resell';
    type: 'newCustomer' | 'addon';
    status: string;
    mrc: number;
    dpp: number;
    termMonths: number;
}

export interface SalesRenewal {
    ai: number;
    invoiceNo: string | null;
    crmOpportunityId: null;
    invoiceDate: string | null;
    paidDate: string | null;
    customerId: string | null;
    customerName: string | null;
    productName: string | null;
    productLine: 'internal' | 'resell';
    contractStart: string | null;
    contractEnd: string | null;
    termMonths: number;
    dpp: number;
    mrc: number;
}

export interface SalesNewMrcSummary {
    newMrc: {
        value: number;
        dealCount: number;
        byType: { newCustomer: number; addon: number };
        deals: SalesDeal[];
    };
    renewals: { count: number; dppTotal: number; items: SalesRenewal[] };
    dpp: { total: number; new: number; custLama: number; includesPpn: false };
}

export interface CrossSellDeal extends SalesDeal {
    sellerEmail: string | null;
    resellOwnerEmployeeId: string | null;
    resellOwnerEmail: string | null;
    resellOwnerEmails: string[];
}

export interface CrossSellDealEntry {
    sellerId: string;
    resellOwnerIds: string[];
    deal: CrossSellDeal;
}

export interface SalesCrossSell {
    value: number;
    count: number;
    deals: CrossSellDeal[];
    asSeller: { value: number; count: number; deals: CrossSellDeal[] };
}

export interface SalesChurnCustomer {
    customerServiceId: number;
    customerId: string | null;
    customerName: string | null;
    productName: string | null;
    churnType: 'full';
    mrcLost: number;
    effectiveDate: string | null;
    reason: string | null;
}

export interface SalesChurnSummary {
    value: number;
    customerCount: number;
    mrcActiveStart: number;
    customers: SalesChurnCustomer[];
}

export interface ISnapshotService {
    getSnapshotList(filters: SnapshotListFilters): Promise<any>;
    getAccountManagers(): Promise<any>;
    getInternalInvoiceDetail(employeeId: string, startDate: string, endDate: string): Promise<any>;
    getResellInvoiceDetail(employeeId: string, startDate: string, endDate: string): Promise<any>;
    getImplementatorInvoiceDetail(implementatorId: string, startDate: string, endDate: string): Promise<any>;
    getImplementatorChurnList(implementatorId: string, startDate: string, endDate: string): Promise<any>;
    getSalesChurnList(salesIds: string[], startDate: string, endDate: string): Promise<any>;
    getImplementatorCommissionSummary(implementatorId: string, startDate: string, endDate: string): Promise<any>;
    getImplementatorCommissionYearlySummary(implementatorId: string, year: number): Promise<any[]>;
    getSalesCommissionSummary(employeeId: string, startDate: string, endDate: string): Promise<any>;
    getSalesCommissionYearlySummary(employeeId: string, year: number): Promise<any[]>;
    getSalesTotalMrc(employeeId: string, startDate: string, endDate: string): Promise<number>;
    getSalesNewMrcSummary(employeeId: string, startDate: string, endDate: string): Promise<SalesNewMrcSummary>;
    getSalesChurnSummary(salesIds: string[], startDate: string, endDate: string): Promise<Map<string, SalesChurnSummary>>;
    getCrossSellDeals(startDate: string, endDate: string): Promise<CrossSellDealEntry[]>;
    crossSellFor(entries: CrossSellDealEntry[], employeeId: string): SalesCrossSell;
    deleteSnapshotByDateRangeAndType(startDate: string, endDate: string, serviceType: 'internal' | 'resell'): Promise<any>;
    insertSnapshot(data: SnapshotData): Promise<any>;
    updateSnapshot(ai: number, data: SnapshotUpdateData): Promise<any>;
    getManagerTeamSummary(employees: { employeeId: string; name: string; photoProfile: string }[], startDate: string, endDate: string): Promise<any>;
    getManagerTeamYearlySummary(employeesByMonth: { employeeId: string; name: string; photoProfile: string }[][], year: number): Promise<any>;
    getManagerCommissionSummary(employeeIds: string[], startDate: string, endDate: string, managerId?: string): Promise<any>;
    getManagerCommissionYearlySummary(employeeIdsByMonth: string[][], year: number): Promise<any[]>;
    getReferralSummary(referrerId: string, startDate: string, endDate: string): Promise<SalesReferral>;
    setReferral(ai: number, referrerId: string, note: string | null, createdBy: string): Promise<void>;
    deleteReferral(ai: number): Promise<void>;
    getSnapshotByAi(ai: number): Promise<any | null>;
    getReferrerCandidates(): Promise<any[]>;
    getTrainingSummary(trainerId: string, startDate: string, endDate: string): Promise<SalesTraining>;
    setTraining(ai: number, trainerIds: string[], accommodation: number, note: string | null, createdBy: string): Promise<void>;
    deleteTraining(ai: number): Promise<void>;
    getTrainerCandidates(): Promise<any[]>;
}
