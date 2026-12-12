// profit.js
import { db, auth } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js";
import { collection, getDocs, doc, updateDoc, query, where, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js";

// 🔴🔴🔴 ایمیل مدیریت
const ADMIN_EMAIL = "ramin.paradise800@gmail.com"; 

let allInvoicesRaw = []; 
let filteredAllInvoices = []; 
let filteredFinalInvoices = []; 
let currentCalcFilter = 'pending'; // 'pending' | 'completed' | 'initial'
let calcSearchQuery = '';
let currentTrendView = 'monthly'; 
// ذخیره وضعیت انتخابگرهای داشبورد کلان برای جلوگیری از ریست شدن هنگام تغییر تاریخ
let currentCountryFilter = 'total';
let currentSourceFilter = 'total';
let currentSourceCountry = 'all';
let selectedSourceDetail = null;

let exchangeRates = null;
const currencyCodes = { "€": "EUR", "£": "GBP", "$": "USD", "₺": "TRY" };

const statusLabels = ["ثبت اولیه", "نهایی", "کنسل شده"];
const baseLeadSources = ["اینستاگرام", "گوگل", "تلگرام", "تیک‌تاک", "یوتیوب", "قدیمی", "معرفی"];

const tabBtns = document.querySelectorAll('.tab-btn');
const tabContents = document.querySelectorAll('.tab-content');
const dateRangeSelect = document.getElementById('date-range');
const customDatesDiv = document.getElementById('custom-dates');
const dateFrom = document.getElementById('date-from');
const dateTo = document.getElementById('date-to');
const applyDateBtn = document.getElementById('apply-date-btn');

// 🔥 توابع کمکی فاز ۳: زمان استاندارد ترکیه (+03:00)، نرمال‌سازی شماره و تشخیص خرید اول/تکراری 🔥
function formatTurkeyDateTime(ms = Date.now()) {
    const trDate = new Date(Number(ms) + 3 * 60 * 60 * 1000);
    const yyyy = trDate.getUTCFullYear();
    const mm = String(trDate.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(trDate.getUTCDate()).padStart(2, '0');
    const hh = String(trDate.getUTCHours()).padStart(2, '0');
    const min = String(trDate.getUTCMinutes()).padStart(2, '0');
    const ss = String(trDate.getUTCSeconds()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}+03:00`;
}

function normalizePhone(phone) {
    return String(phone || '').replace(/\D/g, '').replace(/^00/, '');
}

function detectCustomerOrderType(targetInv, invoicesList) {
    const normPhone = normalizePhone(targetInv.customerPhone);
    if (!normPhone) return 'first';

    const hasPreviousPaid = invoicesList.some(other => {
        if (other.id === targetInv.id && other.collectionName === targetInv.collectionName) return false;
        if (other.status !== 'نهایی') return false;
        return normalizePhone(other.customerPhone) === normPhone;
    });
    return hasPreviousPaid ? 'repeat' : 'first';
}

function escapeCsvCell(val) {
    const str = String(val ?? '');
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

// 🔥 تابع هوشمند تشخیص تاریخ موثر فاکتور (تاریخ نهایی شدن برای جدیدها، تاریخ صدور برای قدیمی‌ها) 🔥
function getEffectiveDate(inv) {
    if (inv.status === 'نهایی' && inv.finalizedAt) {
        if (typeof inv.finalizedAt.toDate === 'function') return inv.finalizedAt.toDate();
        if (inv.finalizedAt instanceof Date) return inv.finalizedAt;
        if (typeof inv.finalizedAt.toMillis === 'function') return new Date(inv.finalizedAt.toMillis());
    }
    if (inv.timestamp) {
        if (typeof inv.timestamp.toDate === 'function') return inv.timestamp.toDate();
        if (inv.timestamp instanceof Date) return inv.timestamp;
        if (typeof inv.timestamp.toMillis === 'function') return new Date(inv.timestamp.toMillis());
    }
    return null;
}

function getEffectiveMillis(inv) {
    const d = getEffectiveDate(inv);
    return d ? d.getTime() : 0;
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&')
        .replace(/</g, '<')
        .replace(/>/g, '>')
        .replace(/"/g, '"');
}

onAuthStateChanged(auth, (user) => {
    if (user && user.email.toLowerCase() === ADMIN_EMAIL.toLowerCase()) {
        document.body.style.opacity = "1";
        setupCalculatorToolbar();
        initDashboard();
    } else {
        alert("دسترسی غیرمجاز!");
        window.location.href = "retail.html";
    }
});

// محاسبه فاکتورهای واجد شرایط خروجی آفلاین گوگل ادز (اعمال دقیق هر ۶ فیلتر ایمنی)
function getEligibleGoogleAdsInvoices() {
    const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

    return allInvoicesRaw.filter(inv => {
        // 1. عمده‌فروشی یا سفارش از سایت عمده
        if (inv.invoiceType !== 'wholesale' && inv.fromWebsite !== true) return false;

        // 2. پرداخت شده (نهایی) و غیرلغوشده
        if (inv.status !== 'نهایی') return false;

        // 3. وجود مقدار غیرخالی gclid (هرگز gbraid یا wbraid جایگزین نشوند)
        const gclid = (inv.attribution && typeof inv.attribution.gclid === 'string')
            ? inv.attribution.gclid.trim()
            : '';
        if (!gclid) return false;

        // 4. سود خالص یورویی اکیداً بزرگ‌تر از صفر
        if (!inv.isProfitCalculated) return false;
        const netProfitEur = (inv.net_profit_eur !== undefined && inv.net_profit_eur !== null)
            ? Number(inv.net_profit_eur)
            : Number(convertToEuro(inv.netProfit || 0, inv.currency).toFixed(2));
        if (!Number.isFinite(netProfitEur) || netProfitEur <= 0) return false;

        // 5. زمان پرداخت بعد از زمان کلیک و حداکثر ۹۰ روز
        const paidMs = Number(inv.paid_at_ms);
        const clickMs = Number(inv.attribution?.captured_at_ms);
        if (!inv.paid_at || !Number.isFinite(paidMs) || !Number.isFinite(clickMs)) return false;
        const diffMs = paidMs - clickMs;
        if (diffMs <= 0 || diffMs > NINETY_DAYS_MS) return false;

        // 6. وضعیت خروجی باید not_exported باشد
        const exportStatus = inv.gads_export_status || 'not_exported';
        if (exportStatus !== 'not_exported') return false;

        return true;
    });
}

function updateGoogleAdsExportBar() {
    const countEl = document.getElementById('gads-eligible-count');
    const adjBadge = document.getElementById('gads-adj-badge');
    const exportBtn = document.getElementById('gads-csv-export-btn');
    if (!countEl || !exportBtn) return;

    const eligible = getEligibleGoogleAdsInvoices();
    const needsAdjCount = allInvoicesRaw.filter(inv => inv.gads_export_status === 'needs_adjustment').length;

    countEl.textContent = eligible.length;
    exportBtn.disabled = eligible.length === 0;
    exportBtn.style.opacity = eligible.length === 0 ? '0.6' : '1';
    exportBtn.style.cursor = eligible.length === 0 ? 'not-allowed' : 'pointer';

    if (adjBadge) {
        if (needsAdjCount > 0) {
            adjBadge.style.display = 'inline-block';
            adjBadge.textContent = `⚠️ ${needsAdjCount} فاکتور نیازمند اصلاح در ادز`;
        } else {
            adjBadge.style.display = 'none';
        }
    }
}

async function handleGoogleAdsCsvExport() {
    const eligible = getEligibleGoogleAdsInvoices();
    if (eligible.length === 0) {
        alert("هیچ فاکتور عمده واجد شرایطی برای خروجی آفلاین گوگل ادز یافت نشد.");
        return;
    }

    const previewLines = eligible.slice(0, 10).map(inv => {
        const val = (inv.net_profit_eur !== undefined && inv.net_profit_eur !== null)
            ? Number(inv.net_profit_eur)
            : Number(convertToEuro(inv.netProfit || 0, inv.currency).toFixed(2));
        const oid = inv.order_id || inv.websiteOrderId || inv.invoiceNumber;
        return `• ${oid} — سود: ${val.toFixed(2)} EUR`;
    }).join('\n');
    const moreText = eligible.length > 10 ? `\n... و ${eligible.length - 10} فاکتور دیگر` : '';

    const confirmed = confirm(
        `📤 خروجی آفلاین گوگل ادز (عمده)\n\n` +
        `تعداد فاکتورهای واجد شرایط: ${eligible.length} مورد\n` +
        `${previewLines}${moreText}\n\n` +
        `با تایید شما، فایل CSV دانلود شده و وضعیت این فاکتورها در دیتابیس به "exported" تغییر می‌کند تا در خروجی‌های بعدی تکرار نشوند.\n` +
        `آیا ادامه می‌دهید؟`
    );
    if (!confirmed) return;

    const exportBtn = document.getElementById('gads-csv-export-btn');
    const origBtnText = exportBtn ? exportBtn.textContent : '';
    if (exportBtn) {
        exportBtn.disabled = true;
        exportBtn.textContent = '⏳ در حال آماده‌سازی و ثبت در دیتابیس...';
    }

    const exportedAtStr = formatTurkeyDateTime(Date.now());
    const headerRow = "Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency,Order ID,Ad User Data,Ad Personalization";
    const csvRows = [headerRow];
    const updatesToRun = [];

    eligible.forEach(inv => {
        const gclid = inv.attribution.gclid.trim();
        const orderType = inv.customer_order_type || detectCustomerOrderType(inv, allInvoicesRaw);
        const convName = orderType === 'repeat' ? 'Wholesale_Repeat_Order_Paid' : 'Wholesale_First_Order_Paid';
        const convTime = inv.paid_at;
        const netProfitEur = (inv.net_profit_eur !== undefined && inv.net_profit_eur !== null)
            ? Number(inv.net_profit_eur)
            : Number(convertToEuro(inv.netProfit || 0, inv.currency).toFixed(2));
        const convValue = netProfitEur.toFixed(2);
        const convCurrency = 'EUR';
        const orderId = inv.order_id || inv.websiteOrderId || inv.invoiceNumber || '';
        const adUserData = String(inv.consent?.ad_user_data || '').toUpperCase() === 'GRANTED' ? 'GRANTED' : 'DENIED';
        const adPersonalization = String(inv.consent?.ad_personalization || '').toUpperCase() === 'GRANTED' ? 'GRANTED' : 'DENIED';

        const row = [
            gclid,
            convName,
            convTime,
            convValue,
            convCurrency,
            orderId,
            adUserData,
            adPersonalization
        ].map(escapeCsvCell).join(',');

        csvRows.push(row);

        const payload = {
            gads_export_status: 'exported',
            gads_exported_at: exportedAtStr,
            gads_exported_value_eur: Number(convValue),
            customer_order_type: orderType,
            net_profit_eur: Number(convValue)
        };

        updatesToRun.push({ inv, payload });
    });

    try {
        await Promise.all(
            updatesToRun.map(({ inv, payload }) => updateDoc(doc(db, inv.collectionName, inv.id), payload))
        );

        // آپدیت حافظه موقت
        updatesToRun.forEach(({ inv, payload }) => {
            const idx = allInvoicesRaw.findIndex(i => i.id === inv.id && i.collectionName === inv.collectionName);
            if (idx > -1) {
                Object.assign(allInvoicesRaw[idx], payload);
            }
        });

        // دانلود فایل CSV استاندارد UTF-8 (بدون BOM جهت سازگاری کامل با Google Ads)
        const csvContent = csvRows.join('\r\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const safeDateTag = exportedAtStr.slice(0, 16).replace(/[: ]/g, '-');
        link.href = url;
        link.download = `google-ads-wholesale-offline-${safeDateTag}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);

        if (exportBtn) exportBtn.textContent = origBtnText;
        applyDateFilter();
        alert(`✅ فایل CSV شامل ${eligible.length} تبدیل آفلاین با موفقیت دانلود شد و وضعیت فاکتورها به "exported" تغییر کرد.`);
    } catch (err) {
        console.error("Google Ads CSV Export Error:", err);
        alert("خطا در بروزرسانی وضعیت فاکتورها در دیتابیس. فایل دانلود نشد تا از گزارش تکراری جلوگیری شود.");
        if (exportBtn) {
            exportBtn.textContent = origBtnText;
            updateGoogleAdsExportBar();
        }
    }
}

// ساخت خودکار گزینه «ماه گذشته»، نوار خروجی گوگل ادز، کادر جستجو و دکمه پیش‌فاکتورها
function setupCalculatorToolbar() {
    // افزودن خودکار گزینه «ماه گذشته» به منوی فیلتر تاریخ در صورت عدم وجود
    if (dateRangeSelect && !dateRangeSelect.querySelector('option[value="lastMonth"]')) {
        const lastMonthOpt = document.createElement('option');
        lastMonthOpt.value = 'lastMonth';
        lastMonthOpt.textContent = 'ماه گذشته';
        const thisMonthOpt = dateRangeSelect.querySelector('option[value="thisMonth"]');
        if (thisMonthOpt && thisMonthOpt.nextSibling) {
            dateRangeSelect.insertBefore(lastMonthOpt, thisMonthOpt.nextSibling);
        } else {
            dateRangeSelect.appendChild(lastMonthOpt);
        }
    }

    const pendingBtn = document.getElementById('filter-pending');
    const completedBtn = document.getElementById('filter-completed');
    const calcList = document.getElementById('calculator-list');

    if (pendingBtn && completedBtn && !document.getElementById('filter-initial')) {
        const initialBtn = document.createElement('button');
        initialBtn.id = 'filter-initial';
        initialBtn.className = completedBtn.className;
        initialBtn.textContent = '📝 پیش‌فاکتورها (ثبت اولیه)';
        initialBtn.style.marginRight = '8px';
        completedBtn.parentNode.appendChild(initialBtn);

        initialBtn.addEventListener('click', () => {
            currentCalcFilter = 'initial';
            updateCalcFilterButtons();
            renderCalculator();
        });
    }

    // نوار خروجی آفلاین گوگل ادز در بخش مدیریتی
    if (calcList && !document.getElementById('gads-export-bar')) {
        const gadsBar = document.createElement('div');
        gadsBar.id = 'gads-export-bar';
        gadsBar.style.cssText = 'margin: 15px 0 10px 0; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; background: #eef5ff; padding: 12px 16px; border-radius: 8px; border: 1px solid #bcd4f6;';
        gadsBar.innerHTML = `
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:10px; font-size:13px; color:#1b4f72;">
                <span>📣 <strong>خروجی آفلاین گوگل ادز (عمده):</strong></span>
                <span style="background:#fff; padding:3px 10px; border-radius:12px; border:1px solid #aecbfa; font-weight:bold;">
                    آماده ارسال: <span id="gads-eligible-count" style="color:#1a73e8;">0</span> فاکتور
                </span>
                <span id="gads-adj-badge" style="display:none; background:#fdecea; color:#c0392b; border:1px solid #e74c3c; padding:3px 10px; border-radius:12px; font-weight:bold; font-size:12px;"></span>
            </div>
            <button id="gads-csv-export-btn" style="background:#1a73e8; color:#fff; border:none; padding:8px 16px; border-radius:6px; font-family:inherit; font-size:13px; font-weight:bold; cursor:pointer;">📤 خروجی CSV گوگل ادز (عمده)</button>
        `;
        calcList.parentNode.insertBefore(gadsBar, calcList);

        document.getElementById('gads-csv-export-btn').addEventListener('click', handleGoogleAdsCsvExport);
    }

    if (calcList && !document.getElementById('calc-search-box')) {
        const searchWrapper = document.createElement('div');
        searchWrapper.style.cssText = 'margin: 10px 0 15px 0; display: flex; gap: 10px; align-items: center; background: #fff; padding: 12px 15px; border-radius: 8px; border: 1px solid #dcdde1; box-shadow: 0 2px 6px rgba(0,0,0,0.04);';
        searchWrapper.innerHTML = `
            <span style="font-size: 18px;">🔍</span>
            <input type="text" id="calc-search-box" placeholder="جستجوی شماره فاکتور (مثلاً INV-123456 یا ORD-...)، نام مشتری یا شماره تماس در کل فاکتورها..." style="flex: 1; border: none; outline: none; font-size: 14px; font-family: inherit;">
            <button id="calc-search-clear" style="display: none; background: #e74c3c; color: #fff; border: none; padding: 4px 10px; border-radius: 4px; cursor: pointer; font-size: 12px;">پاک کردن ✖</button>
        `;
        calcList.parentNode.insertBefore(searchWrapper, calcList);

        const searchInput = document.getElementById('calc-search-box');
        const clearBtn = document.getElementById('calc-search-clear');

        searchInput.addEventListener('input', (e) => {
            calcSearchQuery = e.target.value.trim().toLowerCase();
            clearBtn.style.display = calcSearchQuery ? 'inline-block' : 'none';
            renderCalculator();
        });

        clearBtn.addEventListener('click', () => {
            searchInput.value = '';
            calcSearchQuery = '';
            clearBtn.style.display = 'none';
            renderCalculator();
        });
    }

    updateCalcFilterButtons();
}

function updateCalcFilterButtons() {
    const btnMap = {
        'pending': document.getElementById('filter-pending'),
        'completed': document.getElementById('filter-completed'),
        'initial': document.getElementById('filter-initial')
    };
    Object.entries(btnMap).forEach(([key, btn]) => {
        if (!btn) return;
        if (key === currentCalcFilter) {
            btn.style.backgroundColor = '#2980b9';
            btn.style.color = '#fff';
            btn.style.fontWeight = 'bold';
        } else {
            btn.style.backgroundColor = '#ecf0f1';
            btn.style.color = '#2c3e50';
            btn.style.fontWeight = 'normal';
        }
    });
}

async function initDashboard() {
    try {
        const response = await fetch(`https://open.er-api.com/v6/latest/EUR`);
        const data = await response.json();
        exchangeRates = data.rates;
        loadData();
    } catch (e) {
        console.error("خطا در دریافت نرخ ارز", e);
        loadData(); 
    }
}

function convertToEuro(amount, currencySymbol) {
    if (!amount) return 0;
    if (!exchangeRates) return amount; 
    
    const code = currencyCodes[currencySymbol] || "EUR";
    if (code === "EUR") return amount;
    
    const rate = exchangeRates[code];
    return amount / rate; 
}

tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        tabBtns.forEach(b => b.classList.remove('active'));
        tabContents.forEach(c => c.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(btn.dataset.target).classList.add('active');
    });
});

document.getElementById('filter-pending').addEventListener('click', () => { 
    currentCalcFilter = 'pending'; 
    updateCalcFilterButtons();
    renderCalculator(); 
});
document.getElementById('filter-completed').addEventListener('click', () => { 
    currentCalcFilter = 'completed'; 
    updateCalcFilterButtons();
    renderCalculator(); 
});

async function loadData() {
    try {
        allInvoicesRaw = [];
        const retSnap = await getDocs(collection(db, "Retail_Invoices"));
        retSnap.forEach(doc => allInvoicesRaw.push({ id: doc.id, collectionName: "Retail_Invoices", ...doc.data() }));

        const whoSnap = await getDocs(collection(db, "Wholesale_Invoices"));
        whoSnap.forEach(doc => allInvoicesRaw.push({ id: doc.id, collectionName: "Wholesale_Invoices", ...doc.data() }));

        applyDateFilter(); 
    } catch (e) { console.error(e); alert("خطا در بارگذاری اطلاعات"); }
}

function applyDateFilter() {
    const range = dateRangeSelect.value;
    const now = new Date();
    let startDate = new Date(0); 
    let endDate = new Date();

    if (range === '30days') {
        startDate = new Date();
        startDate.setDate(now.getDate() - 30);
    } else if (range === 'thisMonth') {
        startDate = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0);
    } else if (range === 'lastMonth') {
        // از روز اول ماه قبل ساعت 00:00 تا آخرین ثانیه روز آخر ماه قبل
        startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0);
        endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    } else if (range === 'custom') {
        if (dateFrom.value) startDate = new Date(dateFrom.value);
        if (dateTo.value) {
            endDate = new Date(dateTo.value);
            endDate.setHours(23, 59, 59, 999);
        }
    }

    filteredAllInvoices = allInvoicesRaw.filter(inv => {
        const invDate = getEffectiveDate(inv);
        if (!invDate) return true;
        return invDate >= startDate && invDate <= endDate;
    });

    filteredFinalInvoices = filteredAllInvoices.filter(inv => inv.status === 'نهایی');

    updateGoogleAdsExportBar();
    updateDashboard();
    renderCalculator();
    renderSellersStats();
}

dateRangeSelect.addEventListener('change', (e) => {
    if (e.target.value === 'custom') customDatesDiv.style.display = 'flex';
    else { customDatesDiv.style.display = 'none'; applyDateFilter(); }
});
applyDateBtn.addEventListener('click', applyDateFilter);

function updateDashboard() {
    let retVol = 0, whoVol = 0, retProf = 0, whoProf = 0;
    
    let countrySalesRetail = {};
    let countrySalesWholesale = {};
    let countrySalesTotal = {};

    const calculatedFinalInvoices = [];

    // ذخیره همزمان فروش، سود خالص و تعداد خرید برای هر کشور
    const addData = (obj, key, amount, profit) => {
        if(!obj[key]) obj[key] = { vol: 0, prof: 0, count: 0 };
        obj[key].vol += amount;
        obj[key].prof += profit;
        obj[key].count += 1;
    };

    filteredFinalInvoices.forEach(inv => {
        if (!inv.isProfitCalculated) return;

        calculatedFinalInvoices.push(inv);

        const grandTotalEUR = convertToEuro(inv.grandTotal, inv.currency);
        const netProfitEUR = convertToEuro(inv.netProfit || 0, inv.currency);
        const country = inv.customerCountry || 'نامشخص';

        if (inv.invoiceType === 'retail') {
            retVol += grandTotalEUR;
            retProf += netProfitEUR;
            addData(countrySalesRetail, country, grandTotalEUR, netProfitEUR);
        } else {
            whoVol += grandTotalEUR;
            whoProf += netProfitEUR;
            addData(countrySalesWholesale, country, grandTotalEUR, netProfitEUR);
        }
        
        addData(countrySalesTotal, country, grandTotalEUR, netProfitEUR);
    });

    document.getElementById('dash-retail-vol').textContent = `${retVol.toFixed(2)} €`;
    document.getElementById('dash-wholesale-vol').textContent = `${whoVol.toFixed(2)} €`;
    document.getElementById('dash-retail-profit').textContent = `${retProf.toFixed(2)} €`;
    document.getElementById('dash-wholesale-profit').textContent = `${whoProf.toFixed(2)} €`;

    const oldTotalProfitCard = document.getElementById('dash-total-net-profit');
    if (oldTotalProfitCard && oldTotalProfitCard.closest('.summary-card')) {
        oldTotalProfitCard.closest('.summary-card').remove();
    }

    let totalCardsContainer = document.getElementById('dynamic-total-cards');
    if (!totalCardsContainer) {
        const topCountriesContainer = document.getElementById('top-countries');
        if (topCountriesContainer && topCountriesContainer.parentNode) {
            totalCardsContainer = document.createElement('div');
            totalCardsContainer.id = 'dynamic-total-cards';
            totalCardsContainer.style.cssText = 'display:flex; gap:15px; width:100%; margin-top:30px; margin-bottom:30px; flex-wrap:wrap;';
            topCountriesContainer.parentNode.insertBefore(totalCardsContainer, topCountriesContainer);
        }
    }
    
    if (totalCardsContainer) {
        totalCardsContainer.innerHTML = `
            <div style="flex:1; min-width:250px; background: linear-gradient(135deg, #2980b9, #6dd5ed); color: white; border: none; box-shadow: 0 4px 15px rgba(41, 128, 185, 0.2); padding:20px; border-radius:12px; text-align:center;">
                <h4 style="color: rgba(255,255,255,0.9); font-size: 15px; margin-bottom: 10px; font-weight: bold;">🌍 مجموع کل حجم فروش (تک + عمده)</h4>
                <span style="font-size: 28px; font-weight: bold; font-family: Tahoma;">${(retVol + whoVol).toFixed(2)} €</span>
            </div>
            <div style="flex:1; min-width:250px; background: linear-gradient(135deg, #11998e, #38ef7d); color: white; border: none; box-shadow: 0 4px 15px rgba(46, 204, 113, 0.2); padding:20px; border-radius:12px; text-align:center;">
                <h4 style="color: rgba(255,255,255,0.9); font-size: 15px; margin-bottom: 10px; font-weight: bold;">💰 مجموع کل سود خالص (تک + عمده)</h4>
                <span style="font-size: 28px; font-weight: bold; font-family: Tahoma;">${(retProf + whoProf).toFixed(2)} €</span>
            </div>
        `;
    }

    const renderTogglePanel = (container, title, icon, filterName, currentFilter, dataRetail, dataWholesale, dataTotal) => {
        container.style.cssText = 'width:100%; margin-bottom:20px;'; 
        container.innerHTML = `
            <div style="background:#fff; padding:20px; border-radius:12px; border:1px solid #eee; box-shadow:0 4px 10px rgba(0,0,0,0.03);">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:20px; border-bottom:1px solid #eee; padding-bottom:15px; flex-wrap:wrap; gap:10px;">
                    <h4 style="color:#2c3e50; margin:0; font-weight:bold; font-size:15px;">${icon} ${title}</h4>
                    <div style="display:flex; gap:15px; background:#f8f9fa; padding:8px 15px; border-radius:8px; border:1px solid #ddd;">
                        <label style="cursor:pointer; display:flex; align-items:center; gap:5px; font-size:13px; font-weight:bold; color:#16a085;">
                            <input type="radio" name="${filterName}" value="total" ${currentFilter === 'total' ? 'checked' : ''}> 📊 مجموع
                        </label>
                        <label style="cursor:pointer; display:flex; align-items:center; gap:5px; font-size:13px; font-weight:bold; color:#2980b9;">
                            <input type="radio" name="${filterName}" value="retail" ${currentFilter === 'retail' ? 'checked' : ''}> 🛍️ تک‌فروشی
                        </label>
                        <label style="cursor:pointer; display:flex; align-items:center; gap:5px; font-size:13px; font-weight:bold; color:#8e44ad;">
                            <input type="radio" name="${filterName}" value="wholesale" ${currentFilter === 'wholesale' ? 'checked' : ''}> 📦 عمده‌فروشی
                        </label>
                    </div>
                </div>
                <div class="${filterName}-content" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 20px;"></div>
            </div>
        `;

        const updateContent = (filterValue) => {
            const contentDiv = container.querySelector(`.${filterName}-content`);
            let dataObj = {};
            let totalVol = 0;
            let totalProf = 0;
            let color = '';

            if (filterValue === 'total') {
                dataObj = dataTotal;
                totalVol = retVol + whoVol;
                totalProf = retProf + whoProf;
                color = '#16a085';
            } else if (filterValue === 'retail') {
                dataObj = dataRetail;
                totalVol = retVol;
                totalProf = retProf;
                color = '#2980b9';
            } else if (filterValue === 'wholesale') {
                dataObj = dataWholesale;
                totalVol = whoVol;
                totalProf = whoProf;
                color = '#8e44ad';
            }

            const sorted = Object.entries(dataObj).sort((a,b) => b[1].vol - a[1].vol);
            
            if(sorted.length === 0) {
                contentDiv.innerHTML = `<p style="font-size:13px; color:#777; width:100%; grid-column: 1 / -1; text-align:center;">داده‌ای در این بازه زمانی ثبت نشده است.</p>`;
                return;
            }

            let html = '';
            sorted.forEach(([itemName, itemData], idx) => {
                const itemVol = itemData.vol;
                const itemProf = itemData.prof || 0;
                const itemCount = itemData.count;
                const perc = totalVol > 0 ? ((itemVol / totalVol) * 100).toFixed(1) : 0;
                const profPerc = totalProf > 0 ? ((itemProf / totalProf) * 100).toFixed(1) : 0;
                
                html += `<div>
                    <div style="display:flex; justify-content:space-between; align-items:center; font-size:14px; margin-bottom:6px;">
                        <div>
                            <span style="display:block; margin-bottom:4px;">${idx + 1}. <strong>${itemName}</strong></span>
                            <span style="font-size:11px; color:#34495e; background:#f1f2f6; padding:2px 6px; border-radius:4px; font-weight:bold; border: 1px solid #e0e0e0; display:inline-block;">تعداد: ${itemCount} خرید</span>
                        </div>
                        <div style="text-align:left;">
                            <span style="color:${color}; font-weight:bold; display:block; margin-bottom:3px; font-size:13px;">فروش: ${perc}% <span style="font-size:11px; color:#7f8c8d; font-weight:normal;">(${itemVol.toFixed(2)} €)</span></span>
                            <span style="color:#27ae60; font-weight:bold; display:block; font-size:12px;">سود: ${profPerc}% <span style="font-size:11px; color:#7f8c8d; font-weight:normal;">(${itemProf.toFixed(2)} €)</span></span>
                        </div>
                    </div>
                    <div style="width:100%; background:#f1f2f6; height:8px; border-radius:4px; overflow:hidden;">
                        <div style="width:${perc}%; background:${color}; height:100%; border-radius:4px; transition: width 0.5s ease;"></div>
                    </div>
                </div>`;
            });
            contentDiv.innerHTML = html;
        };

        container.querySelectorAll(`input[name="${filterName}"]`).forEach(radio => {
            radio.addEventListener('change', (e) => {
                if(filterName === 'country-filter') currentCountryFilter = e.target.value;
                updateContent(e.target.value);
            });
        });

        updateContent(currentFilter);
    };

    // 🔥 بخش توسعه‌یافته «عملکرد منابع بازاریابی (Lead Sources)» با فیلتر کشور، میانگین سود و مشاهده جزئیات خریدها 🔥
    const renderSourcesPanel = (container) => {
        container.style.cssText = 'width:100%; margin-bottom:20px;';

        // استخراج لیست تمام کشورهای موجود در داده‌های ثبت‌شده
        const countrySet = new Set();
        allInvoicesRaw.forEach(inv => {
            if (inv.status === 'نهایی' && inv.isProfitCalculated) {
                countrySet.add(inv.customerCountry || 'نامشخص');
            }
        });
        const sortedCountries = Array.from(countrySet).sort((a, b) => {
            if (a === 'نامشخص') return 1;
            if (b === 'نامشخص') return -1;
            return a.localeCompare(b);
        });

        // اگر کشور انتخاب‌شده قبلی در لیست نبود، ریست شود به همه کشورها
        if (currentSourceCountry !== 'all' && !countrySet.has(currentSourceCountry)) {
            currentSourceCountry = 'all';
        }

        let countryOptionsHtml = `<option value="all" ${currentSourceCountry === 'all' ? 'selected' : ''}>🌍 همه کشورها</option>`;
        sortedCountries.forEach(c => {
            countryOptionsHtml += `<option value="${escapeHtml(c)}" ${currentSourceCountry === c ? 'selected' : ''}>${escapeHtml(c)}</option>`;
        });

        container.innerHTML = `
            <div style="background:#fff; padding:20px; border-radius:12px; border:1px solid #eee; box-shadow:0 4px 10px rgba(0,0,0,0.03);">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px; border-bottom:1px solid #eee; padding-bottom:15px; flex-wrap:wrap; gap:10px;">
                    <div>
                        <h4 style="color:#2c3e50; margin:0; font-weight:bold; font-size:15px;">🎯 عملکرد منابع بازاریابی (Lead Sources)</h4>
                        <span style="font-size:11px; color:#7f8c8d; display:block; margin-top:4px;">برای مشاهده جزئیات خریدهای هر منبع، روی آن کلیک کنید</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                        <select id="source-country-select" style="padding:7px 12px; border-radius:8px; border:1px solid #ddd; background:#f8f9fa; font-family:inherit; font-size:13px; font-weight:bold; color:#2c3e50; cursor:pointer; outline:none;">
                            ${countryOptionsHtml}
                        </select>
                        <div style="display:flex; gap:15px; background:#f8f9fa; padding:8px 15px; border-radius:8px; border:1px solid #ddd;">
                            <label style="cursor:pointer; display:flex; align-items:center; gap:5px; font-size:13px; font-weight:bold; color:#16a085;">
                                <input type="radio" name="source-filter" value="total" ${currentSourceFilter === 'total' ? 'checked' : ''}> 📊 مجموع
                            </label>
                            <label style="cursor:pointer; display:flex; align-items:center; gap:5px; font-size:13px; font-weight:bold; color:#2980b9;">
                                <input type="radio" name="source-filter" value="retail" ${currentSourceFilter === 'retail' ? 'checked' : ''}> 🛍️ تک‌فروشی
                            </label>
                            <label style="cursor:pointer; display:flex; align-items:center; gap:5px; font-size:13px; font-weight:bold; color:#8e44ad;">
                                <input type="radio" name="source-filter" value="wholesale" ${currentSourceFilter === 'wholesale' ? 'checked' : ''}> 📦 عمده‌فروشی
                            </label>
                        </div>
                    </div>
                </div>
                <div class="source-filter-content" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px;"></div>
                <div id="source-details-drawer" style="display:none; margin-top:20px; border-top:2px dashed #e0e0e0; padding-top:16px;"></div>
            </div>
        `;

        const contentDiv = container.querySelector('.source-filter-content');
        const detailsDrawer = container.querySelector('#source-details-drawer');

        const renderSourceDetails = (sourceName, sourceData, accentColor) => {
            if (!sourceName || !sourceData || !sourceData.invoices || sourceData.invoices.length === 0) {
                detailsDrawer.style.display = 'none';
                detailsDrawer.innerHTML = '';
                return;
            }

            const sortedInvs = [...sourceData.invoices].sort((a, b) => getEffectiveMillis(b) - getEffectiveMillis(a));
            const avgProf = sourceData.count > 0 ? (sourceData.prof / sourceData.count) : 0;
            const countryLabel = currentSourceCountry === 'all' ? 'همه کشورها' : currentSourceCountry;
            const typeLabel = currentSourceFilter === 'total' ? 'مجموع' : (currentSourceFilter === 'retail' ? 'تک‌فروشی' : 'عمده‌فروشی');

            let rowsHtml = '';
            sortedInvs.forEach(inv => {
                const effDate = getEffectiveDate(inv);
                const dateStr = effDate ? effDate.toLocaleDateString('en-GB') : '-';
                const saleEUR = convertToEuro(inv.grandTotal, inv.currency);
                const profEUR = convertToEuro(inv.netProfit || 0, inv.currency);
                const isRetail = inv.invoiceType === 'retail';
                const origHint = inv.currency && inv.currency !== '€'
                    ? `<br><span style="font-size:10px; color:#95a5a6;">(${Number(inv.grandTotal || 0).toFixed(2)} ${escapeHtml(inv.currency)})</span>`
                    : '';

                rowsHtml += `
                    <tr style="border-bottom:1px solid #f0f0f0;">
                        <td style="padding:8px 6px; font-weight:bold; color:#2c3e50; white-space:nowrap;">
                            ${escapeHtml(inv.invoiceNumber || '-')}
                            <span style="display:inline-block; font-size:10px; padding:1px 5px; border-radius:4px; margin-right:4px; background:${isRetail ? '#ebf5fb' : '#f5eef8'}; color:${isRetail ? '#2980b9' : '#8e44ad'};">${isRetail ? 'تک' : 'عمده'}</span>
                        </td>
                        <td style="padding:8px 6px; color:#555; font-size:12px; white-space:nowrap;">${dateStr}</td>
                        <td style="padding:8px 6px; font-size:12px;">
                            <strong>${escapeHtml(inv.customerName || 'Unknown')}</strong>
                            ${currentSourceCountry === 'all' ? `<span style="color:#7f8c8d; font-size:11px;"> (${escapeHtml(inv.customerCountry || 'نامشخص')})</span>` : ''}
                            ${inv.salespersonName ? `<br><span style="font-size:11px; color:#8e44ad;">فروشنده: ${escapeHtml(inv.salespersonName)}</span>` : ''}
                        </td>
                        <td style="padding:8px 6px; font-weight:bold; color:#2980b9; white-space:nowrap;">${saleEUR.toFixed(2)} €${origHint}</td>
                        <td style="padding:8px 6px; font-weight:bold; color:${profEUR < 0 ? '#e74c3c' : '#27ae60'}; white-space:nowrap;">${profEUR.toFixed(2)} €</td>
                    </tr>
                `;
            });

            detailsDrawer.style.display = 'block';
            detailsDrawer.innerHTML = `
                <div style="background:#f8f9fa; border:1px solid #e1e8ed; border-right:4px solid ${accentColor}; border-radius:8px; padding:14px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:12px;">
                        <div>
                            <strong style="color:#2c3e50; font-size:14px;">📋 جزئیات خریدهای منبع «${escapeHtml(sourceName)}»</strong>
                            <span style="font-size:12px; color:#7f8c8d; margin-right:8px;">(${escapeHtml(countryLabel)} | ${typeLabel})</span>
                            <div style="font-size:12px; color:#34495e; margin-top:4px;">
                                تعداد: <strong>${sourceData.count} خرید</strong> | مجموع فروش: <strong style="color:${accentColor};">${sourceData.vol.toFixed(2)} €</strong> | مجموع سود: <strong style="color:#27ae60;">${sourceData.prof.toFixed(2)} €</strong> | میانگین سود: <strong style="color:#1e8449;">${avgProf.toFixed(2)} €</strong>
                            </div>
                        </div>
                        <button id="close-source-details-btn" style="background:#e74c3c; color:#fff; border:none; padding:5px 12px; border-radius:6px; cursor:pointer; font-size:12px; font-family:inherit; font-weight:bold;">✖ بستن</button>
                    </div>
                    <div style="overflow-x:auto; background:#fff; border-radius:6px; border:1px solid #eee;">
                        <table style="width:100%; border-collapse:collapse; text-align:right; font-size:13px;">
                            <thead>
                                <tr style="background:#ecf0f1; color:#2c3e50;">
                                    <th style="padding:9px 6px;">شماره فاکتور</th>
                                    <th style="padding:9px 6px;">تاریخ</th>
                                    <th style="padding:9px 6px;">مشتری / فروشنده</th>
                                    <th style="padding:9px 6px;">مبلغ فروش</th>
                                    <th style="padding:9px 6px;">سود خالص</th>
                                </tr>
                            </thead>
                            <tbody>${rowsHtml}</tbody>
                        </table>
                    </div>
                </div>
            `;

            const closeBtn = detailsDrawer.querySelector('#close-source-details-btn');
            if (closeBtn) {
                closeBtn.addEventListener('click', () => {
                    selectedSourceDetail = null;
                    updateSourcesContent();
                });
            }
        };

        const updateSourcesContent = () => {
            let color = '#16a085';
            if (currentSourceFilter === 'retail') color = '#2980b9';
            else if (currentSourceFilter === 'wholesale') color = '#8e44ad';

            const sourceMap = {};
            let totalVol = 0;
            let totalProf = 0;

            calculatedFinalInvoices.forEach(inv => {
                // اعمال هم‌زمان فیلتر نوع فاکتور (مجموع / تک / عمده)
                if (currentSourceFilter === 'retail' && inv.invoiceType !== 'retail') return;
                if (currentSourceFilter === 'wholesale' && inv.invoiceType === 'retail') return;

                // اعمال هم‌زمان فیلتر کشور
                const invCountry = inv.customerCountry || 'نامشخص';
                if (currentSourceCountry !== 'all' && invCountry !== currentSourceCountry) return;

                const source = inv.leadSource || 'ثبت نشده';
                const saleEUR = convertToEuro(inv.grandTotal, inv.currency);
                const profEUR = convertToEuro(inv.netProfit || 0, inv.currency);

                if (!sourceMap[source]) {
                    sourceMap[source] = { vol: 0, prof: 0, count: 0, invoices: [] };
                }
                sourceMap[source].vol += saleEUR;
                sourceMap[source].prof += profEUR;
                sourceMap[source].count += 1;
                sourceMap[source].invoices.push(inv);

                totalVol += saleEUR;
                totalProf += profEUR;
            });

            const sorted = Object.entries(sourceMap).sort((a, b) => b[1].vol - a[1].vol);

            contentDiv.innerHTML = '';
            if (sorted.length === 0) {
                contentDiv.innerHTML = `<p style="font-size:13px; color:#777; width:100%; grid-column: 1 / -1; text-align:center;">داده‌ای برای فیلتر انتخاب‌شده در این بازه زمانی ثبت نشده است.</p>`;
                selectedSourceDetail = null;
                renderSourceDetails(null, null, color);
                return;
            }

            // اگر منبع بازشده در فیلتر جدید دیگر وجود نداشت، جزئیات بسته شود
            if (selectedSourceDetail && !sourceMap[selectedSourceDetail]) {
                selectedSourceDetail = null;
            }

            sorted.forEach(([itemName, itemData], idx) => {
                const itemVol = itemData.vol;
                const itemProf = itemData.prof || 0;
                const itemCount = itemData.count;
                const avgProf = itemCount > 0 ? (itemProf / itemCount) : 0;
                const perc = totalVol > 0 ? ((itemVol / totalVol) * 100).toFixed(1) : 0;
                const profPerc = totalProf > 0 ? ((itemProf / totalProf) * 100).toFixed(1) : 0;
                const isSelected = selectedSourceDetail === itemName;

                const card = document.createElement('div');
                card.style.cssText = `padding:10px 12px; border-radius:8px; cursor:pointer; transition:all 0.2s ease; border:1px solid ${isSelected ? color : '#f0f0f0'}; background:${isSelected ? '#f8fffe' : '#fcfcfc'}; box-shadow:${isSelected ? '0 2px 8px rgba(0,0,0,0.08)' : 'none'};`;
                card.title = 'برای مشاهده جزئیات خریدها کلیک کنید';

                card.innerHTML = `
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; font-size:14px; margin-bottom:8px;">
                        <div>
                            <span style="display:block; margin-bottom:5px;">${idx + 1}. <strong>${escapeHtml(itemName)}</strong> <span style="font-size:11px; color:${isSelected ? color : '#95a5a6'};">${isSelected ? '▴' : '▾'}</span></span>
                            <div style="display:flex; flex-wrap:wrap; gap:4px;">
                                <span style="font-size:11px; color:#34495e; background:#f1f2f6; padding:2px 6px; border-radius:4px; font-weight:bold; border:1px solid #e0e0e0;">تعداد: ${itemCount} خرید</span>
                                <span style="font-size:11px; color:#1e8449; background:#eafaf1; padding:2px 6px; border-radius:4px; font-weight:bold; border:1px solid #d4efdf;">میانگین سود: ${avgProf.toFixed(2)} €</span>
                            </div>
                        </div>
                        <div style="text-align:left; flex-shrink:0;">
                            <span style="color:${color}; font-weight:bold; display:block; margin-bottom:3px; font-size:13px;">فروش: ${perc}% <span style="font-size:11px; color:#7f8c8d; font-weight:normal;">(${itemVol.toFixed(2)} €)</span></span>
                            <span style="color:#27ae60; font-weight:bold; display:block; font-size:12px;">سود: ${profPerc}% <span style="font-size:11px; color:#7f8c8d; font-weight:normal;">(${itemProf.toFixed(2)} €)</span></span>
                        </div>
                    </div>
                    <div style="width:100%; background:#f1f2f6; height:8px; border-radius:4px; overflow:hidden;">
                        <div style="width:${perc}%; background:${color}; height:100%; border-radius:4px; transition: width 0.5s ease;"></div>
                    </div>
                `;

                card.addEventListener('click', () => {
                    selectedSourceDetail = (selectedSourceDetail === itemName) ? null : itemName;
                    updateSourcesContent();
                    if (selectedSourceDetail && detailsDrawer) {
                        detailsDrawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }
                });

                contentDiv.appendChild(card);
            });

            if (selectedSourceDetail && sourceMap[selectedSourceDetail]) {
                renderSourceDetails(selectedSourceDetail, sourceMap[selectedSourceDetail], color);
            } else {
                renderSourceDetails(null, null, color);
            }
        };

        const countrySelectEl = container.querySelector('#source-country-select');
        if (countrySelectEl) {
            countrySelectEl.addEventListener('change', (e) => {
                currentSourceCountry = e.target.value;
                updateSourcesContent();
            });
        }

        container.querySelectorAll('input[name="source-filter"]').forEach(radio => {
            radio.addEventListener('change', (e) => {
                currentSourceFilter = e.target.value;
                updateSourcesContent();
            });
        });

        updateSourcesContent();
    };

    const tcDiv = document.getElementById('top-countries');
    if (tcDiv) {
        renderTogglePanel(tcDiv, 'سهم کشورها از بازار جهانی', '🌍', 'country-filter', currentCountryFilter, countrySalesRetail, countrySalesWholesale, countrySalesTotal);
    }

    let sourcesDiv = document.getElementById('top-sources');
    if (!sourcesDiv && tcDiv && tcDiv.parentNode) {
        sourcesDiv = document.createElement('div');
        sourcesDiv.id = 'top-sources';
        tcDiv.parentNode.insertBefore(sourcesDiv, tcDiv.nextSibling);
    }
    
    if (sourcesDiv) {
        renderSourcesPanel(sourcesDiv);
    }

    drawTrendChart();
}

// ----------------------------------------------------
// نمودار روند زمانی بهینه‌شده برای موبایل و دسکتاپ
// ----------------------------------------------------
let trendChartInstance = null;

function drawTrendChart() {
    let anchorEl = document.getElementById('top-sources') || document.getElementById('top-countries');
    if (!anchorEl) return;
    
    const dashboardTab = anchorEl.closest('.tab-content') || anchorEl.parentElement.parentElement;
    
    let trendContainer = document.getElementById('historical-trend-container');
    if (!trendContainer) {
        trendContainer = document.createElement('div');
        trendContainer.id = 'historical-trend-container';
        trendContainer.style.cssText = 'width: 100%; background: #fff; padding: 25px; border: 1px solid #eee; border-radius: 12px; box-shadow: 0 4px 15px rgba(0,0,0,0.05); margin-top: 30px; text-align: center;';
        trendContainer.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 15px; flex-wrap: wrap; gap: 10px; direction: rtl;">
                <div style="text-align: right;">
                    <h4 style="color: #2c3e50; font-size: 16px; font-weight: bold; margin: 0;">📈 بنچمارک تحلیل روند کلان فروش و سود خالص</h4>
                    <span style="font-size: 11px; color: #7f8c8d;">💡 روی هر ستون لمس کنید یا انگشت خود را بکشید تا جزئیات کامل آن ماه را ببینید</span>
                </div>
                <div style="display: flex; gap: 8px; align-items: center;">
                    <button id="trend-monthly-btn" class="btn btn-small btn-blue" style="padding: 6px 14px; font-size: 12px;"> نمای ماهانه</button>
                    <button id="trend-yearly-btn" class="btn btn-small btn-gray" style="padding: 6px 14px; font-size: 12px; background-color: #7f8c8d;"> نمای سالانه</button>
                </div>
            </div>
            <div style="position: relative; height: 370px; width: 100%;">
                <canvas id="trend-linear-chart"></canvas>
            </div>
        `;
        dashboardTab.appendChild(trendContainer);

        document.getElementById('trend-monthly-btn').addEventListener('click', () => {
            currentTrendView = 'monthly';
            document.getElementById('trend-monthly-btn').className = "btn btn-small btn-blue";
            document.getElementById('trend-yearly-btn').className = "btn btn-small btn-gray";
            document.getElementById('trend-yearly-btn').style.backgroundColor = "#7f8c8d";
            drawTrendChart(); 
        });

        document.getElementById('trend-yearly-btn').addEventListener('click', () => {
            currentTrendView = 'yearly';
            document.getElementById('trend-yearly-btn').className = "btn btn-small btn-blue";
            document.getElementById('trend-monthly-btn').className = "btn btn-small btn-gray";
            document.getElementById('trend-monthly-btn').style.backgroundColor = "#7f8c8d";
            drawTrendChart(); 
        });
    }

    let trendGroups = {};
    allInvoicesRaw.forEach(inv => {
        if (inv.status !== 'نهایی') return;
        let dateObj = getEffectiveDate(inv);
        if (!dateObj) return;

        let key = "";
        if (currentTrendView === 'monthly') {
            let month = String(dateObj.getMonth() + 1).padStart(2, '0');
            key = `${dateObj.getFullYear()} / ${month}`;
        } else {
            key = `${dateObj.getFullYear()}`;
        }

        if (!trendGroups[key]) trendGroups[key] = { sales: 0, profit: 0 };
        trendGroups[key].sales += convertToEuro(inv.grandTotal, inv.currency);
        if (inv.isProfitCalculated && inv.netProfit !== undefined) {
            trendGroups[key].profit += convertToEuro(inv.netProfit, inv.currency);
        }
    });

    let sortedTimelineKeys = Object.keys(trendGroups).sort();
    let salesTimelineData = [];
    let profitTimelineData = [];

    sortedTimelineKeys.forEach(k => {
        salesTimelineData.push(Number(trendGroups[k].sales.toFixed(2)));
        profitTimelineData.push(Number(trendGroups[k].profit.toFixed(2)));
    });

    if (typeof Chart === 'undefined') {
        const script = document.createElement('script');
        script.src = "https://cdn.jsdelivr.net/npm/chart.js";
        script.onload = () => renderTrendChartCanvas(sortedTimelineKeys, salesTimelineData, profitTimelineData);
        document.head.appendChild(script);
    } else {
        renderTrendChartCanvas(sortedTimelineKeys, salesTimelineData, profitTimelineData);
    }
}

function renderTrendChartCanvas(labels, salesData, profitData) {
    const trendCtx = document.getElementById('trend-linear-chart').getContext('2d');
    if (trendChartInstance) trendChartInstance.destroy();

    // پلاگین اختصاصی برای نوشتن اعداد خوانا و مرتب روی نمودار
    const smartLabelsPlugin = {
        id: 'smartLabelsPlugin',
        afterDatasetsDraw(chart) {
            const { ctx } = chart;
            ctx.save();
            ctx.font = 'bold 11px Tahoma';
            ctx.textAlign = 'center';

            // نمایش اعداد فروش روی میله‌ها
            const barMeta = chart.getDatasetMeta(0);
            barMeta.data.forEach((bar, index) => {
                const val = salesData[index];
                if (val > 0) {
                    const text = Math.round(val).toLocaleString('en-US') + '€';
                    ctx.fillStyle = '#1f618d';
                    ctx.fillText(text, bar.x, bar.y - 6);
                }
            });

            // نمایش اعداد سود خالص روی نقاط خط سبز با کادر سفید خوانا
            const lineMeta = chart.getDatasetMeta(1);
            lineMeta.data.forEach((point, index) => {
                const val = profitData[index];
                if (val > 0) {
                    const text = Math.round(val).toLocaleString('en-US') + '€';
                    const textWidth = ctx.measureText(text).width;
                    const boxX = point.x - (textWidth / 2) - 4;
                    const boxY = point.y - 24;

                    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
                    ctx.strokeStyle = '#27ae60';
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.roundRect ? ctx.roundRect(boxX, boxY, textWidth + 8, 16, 4) : ctx.rect(boxX, boxY, textWidth + 8, 16);
                    ctx.fill();
                    ctx.stroke();

                    ctx.fillStyle = '#1e8449';
                    ctx.fillText(text, point.x, boxY + 12);
                }
            });

            ctx.restore();
        }
    };

    trendChartInstance = new Chart(trendCtx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: '🔵 مجموع حجم کل فروش (€)',
                    data: salesData,
                    backgroundColor: 'rgba(52, 152, 219, 0.65)',
                    borderColor: '#2980b9',
                    borderWidth: 2,
                    borderRadius: 6,
                    yAxisID: 'y',
                    order: 2
                },
                {
                    label: '🟢 مجموع کل سود خالص (€)',
                    data: profitData,
                    backgroundColor: '#2ecc71',
                    borderColor: '#27ae60',
                    borderWidth: 3,
                    pointBackgroundColor: '#fff',
                    pointBorderColor: '#27ae60',
                    pointBorderWidth: 3,
                    pointRadius: 6,
                    pointHoverRadius: 9,
                    pointHitRadius: 30, // افزایش محدوده لمس در موبایل
                    type: 'line',
                    tension: 0.3,
                    yAxisID: 'y1',
                    order: 1
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: {
                padding: { top: 25 }
            },
            // 🔥 فعال‌سازی حالت لمس مغناطیسی ستونی برای موبایل 🔥
            interaction: {
                mode: 'index',
                intersect: false
            },
            scales: {
                x: { grid: { display: false }, ticks: { font: { family: 'Tahoma', size: 11, weight: 'bold' } } },
                y: {
                    type: 'linear',
                    display: true,
                    position: 'right',
                    grace: '15%',
                    title: { display: true, text: 'حجم کل فروش (€)', font: { family: 'Tahoma', weight: 'bold' } },
                    ticks: { font: { family: 'Tahoma' } }
                },
                y1: {
                    type: 'linear',
                    display: true,
                    position: 'left',
                    grace: '20%',
                    grid: { drawOnChartArea: false },
                    title: { display: true, text: 'سود خالص واقعی (€)', font: { family: 'Tahoma', weight: 'bold' } },
                    ticks: { font: { family: 'Tahoma' } }
                }
            },
            plugins: {
                legend: { position: 'top', labels: { font: { family: 'Tahoma', weight: 'bold', size: 12 }, padding: 15 } },
                tooltip: {
                    backgroundColor: 'rgba(44, 62, 80, 0.95)',
                    padding: 12,
                    bodyFont: { family: 'Tahoma', size: 13 },
                    titleFont: { family: 'Tahoma', size: 14, weight: 'bold' },
                    callbacks: {
                        label: function(context) {
                            return ` ${context.dataset.label}: ${Number(context.raw).toFixed(2)} €`;
                        }
                    }
                }
            }
        },
        plugins: [smartLabelsPlugin]
    });
}

// ----------------------------------------------------
// نمودارهای دایره‌ای و جدول آمار فروشندگان
// ----------------------------------------------------
let retailPieInstance = null;
let wholesalePieInstance = null;

function renderSellersStats() {
    let sellerData = {};
    
    filteredAllInvoices.forEach(inv => {
        const seller = inv.salespersonName || 'نامشخص';
        if (!sellerData[seller]) {
            sellerData[seller] = { totalInvs: 0, finalInvs: 0, retVol: 0, whoVol: 0, retProf: 0, whoProf: 0 };
        }
        
        sellerData[seller].totalInvs++;

        if (inv.status === 'نهایی') {
            sellerData[seller].finalInvs++;
            const grandTotalEUR = convertToEuro(inv.grandTotal, inv.currency);
            const netProfitEUR = convertToEuro(inv.netProfit || 0, inv.currency);

            if (inv.invoiceType === 'retail') {
                sellerData[seller].retVol += grandTotalEUR;
                if (inv.isProfitCalculated) sellerData[seller].retProf += netProfitEUR;
            } else {
                sellerData[seller].whoVol += grandTotalEUR;
                if (inv.isProfitCalculated) sellerData[seller].whoProf += netProfitEUR;
            }
        }
    });

    const sortedSellers = Object.entries(sellerData).sort((a, b) => {
        const totalVolA = a[1].retVol + a[1].whoVol;
        const totalVolB = b[1].retVol + b[1].whoVol;
        return totalVolB - totalVolA;
    });

    const tbody = document.getElementById('sellers-stats-body');
    tbody.innerHTML = '';
    
    let chartLabels = [];
    let retChartData = [];
    let whoChartData = [];

    sortedSellers.forEach(([name, stats]) => {
        const totalVol = stats.retVol + stats.whoVol;
        const conversionRate = stats.totalInvs > 0 ? ((stats.finalInvs / stats.totalInvs) * 100).toFixed(1) : 0;
        
        if (totalVol > 0) {
            chartLabels.push(name);
            retChartData.push(stats.retVol);
            whoChartData.push(stats.whoVol);
        }

        tbody.innerHTML += `<tr>
            <td style="font-weight:bold; color:#2c3e50; font-size:15px;">
                ${name}<br>
                <span style="font-size:11px; color:#7f8c8d; font-weight:normal;">مجموع فروش: ${totalVol.toFixed(2)} €</span>
            </td>
            <td style="text-align:center;">
                <span style="display:block; font-weight:bold; color:#34495e;">${stats.totalInvs} پیش‌فاکتور</span>
                <span style="display:block; color:#27ae60; font-size:12px; margin-bottom:6px;">${stats.finalInvs} نهایی</span>
                <span style="background:${conversionRate >= 50 ? '#d5f5e3' : '#fdedec'}; color:${conversionRate >= 50 ? '#27ae60' : '#e74c3c'}; padding:3px 8px; border-radius:4px; font-size:12px; font-weight:bold;">نرخ تبدیل: ${conversionRate}%</span>
            </td>
            <td style="font-size:13px; line-height:1.8;">
                تک: <span style="color:#2980b9; font-weight:bold;">${stats.retVol.toFixed(2)} €</span><br>
                عمده: <span style="color:#8e44ad; font-weight:bold;">${stats.whoVol.toFixed(2)} €</span>
            </td>
            <td style="font-size:13px; line-height:1.8;">
                تک: <span style="color:#27ae60; font-weight:bold;">${stats.retProf.toFixed(2)} €</span><br>
                عمده: <span style="color:#27ae60; font-weight:bold;">${stats.whoProf.toFixed(2)} €</span>
            </td>
        </tr>`;
    });

    drawSellersPieCharts(chartLabels, retChartData, whoChartData);
}

function drawSellersPieCharts(labels, retData, whoData) {
    const table = document.getElementById('sellers-stats-body').closest('table');
    let chartsContainer = document.getElementById('sellers-pie-charts-container');
    
    if (!chartsContainer) {
        chartsContainer = document.createElement('div');
        chartsContainer.id = 'sellers-pie-charts-container';
        chartsContainer.style.display = 'flex';
        chartsContainer.style.flexWrap = 'wrap';
        chartsContainer.style.gap = '20px';
        chartsContainer.style.marginBottom = '25px';
        chartsContainer.style.justifyContent = 'center';
        chartsContainer.innerHTML = `
            <div style="flex:1; min-width:280px; max-width:400px; background:#fff; padding:20px; border:1px solid #eee; border-radius:12px; box-shadow: 0 4px 10px rgba(0,0,0,0.05); text-align:center;">
                <h4 style="color:#2980b9; margin-bottom:15px; font-size:15px; font-weight:bold;">📊 سهم فروش تک‌فروشی</h4>
                <canvas id="retail-pie-chart"></canvas>
            </div>
            <div style="flex:1; min-width:280px; max-width:400px; background:#fff; padding:20px; border:1px solid #eee; border-radius:12px; box-shadow: 0 4px 10px rgba(0,0,0,0.05); text-align:center;">
                <h4 style="color:#8e44ad; margin-bottom:15px; font-size:15px; font-weight:bold;">📊 سهم فروش عمده‌فروشی</h4>
                <canvas id="wholesale-pie-chart"></canvas>
            </div>
        `;
        table.parentNode.insertBefore(chartsContainer, table);
        
        const thead = table.querySelector('thead tr');
        if(thead) {
            thead.innerHTML = `
                <th style="width:25%; background:#2c3e50; color:white; padding:12px; text-align:center; border-radius: 0 8px 0 0;">نام فروشنده</th>
                <th style="width:25%; background:#2c3e50; color:white; padding:12px; text-align:center;">عملکرد و نرخ تبدیل</th>
                <th style="width:25%; background:#2c3e50; color:white; padding:12px; text-align:center;">حجم فروش (یورو)</th>
                <th style="width:25%; background:#2c3e50; color:white; padding:12px; text-align:center; border-radius: 8px 0 0 0;">سودآوری خالص</th>
            `;
        }
    }

    if (typeof Chart === 'undefined') {
        const script = document.createElement('script');
        script.src = "https://cdn.jsdelivr.net/npm/chart.js";
        script.onload = () => executePieCharts(labels, retData, whoData);
        document.head.appendChild(script);
    } else {
        executePieCharts(labels, retData, whoData);
    }
}

function executePieCharts(labels, retData, whoData) {
    const retCtx = document.getElementById('retail-pie-chart').getContext('2d');
    const whoCtx = document.getElementById('wholesale-pie-chart').getContext('2d');
    const colors = ['#3498db', '#e74c3c', '#2ecc71', '#f1c40f', '#9b59b6', '#e67e22', '#1abc9c', '#34495e', '#d35400', '#7f8c8d'];

    if (retailPieInstance) retailPieInstance.destroy();
    retailPieInstance = new Chart(retCtx, {
        type: 'doughnut',
        data: { labels: labels, datasets: [{ data: retData, backgroundColor: colors.slice(0, labels.length), borderWidth: 2 }] },
        options: { responsive: true, plugins: { legend: { position: 'bottom', labels: { font: { family: 'Tahoma' } } } }, cutout: '65%' }
    });

    if (wholesalePieInstance) wholesalePieInstance.destroy();
    wholesalePieInstance = new Chart(whoCtx, {
        type: 'doughnut',
        data: { labels: labels, datasets: [{ data: whoData, backgroundColor: colors.slice(0, labels.length), borderWidth: 2 }] },
        options: { responsive: true, plugins: { legend: { position: 'bottom', labels: { font: { family: 'Tahoma' } } } }, cutout: '65%' }
    });
}

// ----------------------------------------------------
// بخش محاسبه سود، جستجوی سراسری، نهایی‌سازی، ثبت منبع و مدیریت گوگل ادز
// ----------------------------------------------------
function renderCalculator() {
    const calcList = document.getElementById('calculator-list');
    calcList.innerHTML = '';

    // استخراج تمام منابع بازاریابی ثبت‌شده در سیستم
    const dynamicSources = new Set(baseLeadSources);
    allInvoicesRaw.forEach(inv => {
        if (inv.leadSource && inv.leadSource.trim() !== '') {
            dynamicSources.add(inv.leadSource);
        }
    });
    const finalSourcesList = Array.from(dynamicSources);

    let listToShow = [];

    // اگر کاربر عبارتی در باکس جستجو وارد کرده باشد، در کل دیتابیس بدون محدودیت تاریخ بگردد
    if (calcSearchQuery !== '') {
        listToShow = allInvoicesRaw.filter(inv => {
            const matchInvNo = (inv.invoiceNumber || '').toLowerCase().includes(calcSearchQuery);
            const matchOrderId = (inv.order_id || '').toLowerCase().includes(calcSearchQuery);
            const matchName = (inv.customerName || '').toLowerCase().includes(calcSearchQuery);
            const matchPhone = (inv.customerPhone || '').toLowerCase().includes(calcSearchQuery);
            return matchInvNo || matchOrderId || matchName || matchPhone;
        });
    } else {
        if (currentCalcFilter === 'initial') {
            // نمایش تمام پیش‌فاکتورهای ثبت اولیه تا بتوان مستقیم از همین‌جا نهایی‌شان کرد
            listToShow = allInvoicesRaw.filter(inv => inv.status === 'ثبت اولیه');
        } else {
            listToShow = filteredFinalInvoices.filter(inv => {
                const isCalculated = inv.isProfitCalculated === true;
                return currentCalcFilter === 'pending' ? !isCalculated : isCalculated;
            });
        }
    }

    // 🔥 مرتب‌سازی دقیق بر اساس تاریخ نهایی شدن (جدیدترین در بالای لیست) 🔥
    listToShow.sort((a, b) => getEffectiveMillis(b) - getEffectiveMillis(a));

    if (listToShow.length === 0) {
        calcList.innerHTML = `<p style="text-align:center; padding:20px; color:#7f8c8d;">هیچ فاکتوری در این بخش یافت نشد.</p>`;
        return;
    }

    listToShow.forEach(inv => {
        const div = document.createElement('div');
        div.className = 'inv-card';
        
        const createdDateStr = inv.timestamp && typeof inv.timestamp.toDate === 'function' ? new Date(inv.timestamp.toDate()).toLocaleDateString('en-GB') : '-';
        const finalizedDateObj = (inv.status === 'نهایی' && inv.finalizedAt) ? getEffectiveDate(inv) : null;
        const finalizedDateStr = finalizedDateObj ? finalizedDateObj.toLocaleDateString('en-GB') : null;

        const shippingCharged = parseFloat(inv.shippingCost) || 0;
        const discount = parseFloat(inv.discount) || 0;
        const sellerName = inv.salespersonName || 'نامشخص'; 
        const currentOrderType = inv.customer_order_type || detectCustomerOrderType(inv, allInvoicesRaw);
        
        let statusOptions = '';
        statusLabels.forEach(lbl => {
            statusOptions += `<option value="${lbl}" ${inv.status === lbl ? 'selected' : ''}>${lbl}</option>`;
        });

        let sourceOptions = `<option value="">منبع آشنایی...</option>`;
        finalSourcesList.forEach(src => {
            sourceOptions += `<option value="${src}" ${inv.leadSource === src ? 'selected' : ''}>${src}</option>`;
        });
        sourceOptions += `<option value="add_new" style="background:#f1f2f6; font-weight:bold; color:#2980b9;">➕ منبع جدید...</option>`;

        // نشانگرهای ردیابی گوگل ادز و وضعیت خروجی
        const gadsSourceBadge = (inv.attribution && inv.attribution.gclid)
            ? `<span style="font-size:11px; background:#e8f0fe; color:#1a73e8; padding:3px 8px; border-radius:4px; font-weight:bold;">📣 Google Ads</span>`
            : '';

        let gadsExportBadge = '';
        if (inv.gads_export_status === 'exported') {
            const repVal = inv.gads_exported_value_eur !== undefined ? ` (${Number(inv.gads_exported_value_eur).toFixed(2)} €)` : '';
            gadsExportBadge = `<span style="font-size:11px; background:#1e8449; color:#fff; padding:3px 8px; border-radius:4px; font-weight:bold;">✅ گزارش‌شده به ادز${repVal}</span>`;
        } else if (inv.gads_export_status === 'needs_adjustment') {
            const oldVal = inv.gads_exported_value_eur !== undefined ? `${Number(inv.gads_exported_value_eur).toFixed(2)} €` : '-';
            const newVal = inv.status === 'کنسل شده'
                ? 'لغو شده'
                : (inv.net_profit_eur !== undefined ? `سود جدید: ${Number(inv.net_profit_eur).toFixed(2)} €` : 'نیازمند بررسی');
            gadsExportBadge = `<span style="font-size:11px; background:#e74c3c; color:#fff; padding:3px 8px; border-radius:4px; font-weight:bold;">⚠️ نیازمند اصلاح ادز (قبلی: ${oldVal} ➔ ${newVal})</span>`;
        }

        let itemsHTML = '';
        (inv.items || []).forEach((item, idx) => {
            const cost = item.costPrice || 0;
            itemsHTML += `<tr>
                <td style="text-align:left;">${item.name}</td>
                <td>${item.qty}</td>
                <td>${item.price} ${inv.currency}</td>
                <td><input type="number" class="item-cost-input" data-idx="${idx}" value="${cost}" step="0.01" placeholder="خرید تکی"> ${inv.currency}</td>
            </tr>`;
        });

        div.innerHTML = `
            <div class="inv-header" style="flex-wrap: wrap; gap: 10px;">
                <div style="display:flex; align-items:center; flex-wrap:wrap; gap:8px;">
                    <span style="font-size:18px; font-weight:bold;">${inv.invoiceNumber}</span>
                    ${inv.order_id ? `<span style="font-size:11px; background:#34495e; color:#ecf0f1; padding:2px 6px; border-radius:4px;">${escapeHtml(inv.order_id)}</span>` : ''}
                    <span style="font-size:12px; background:#f1c40f; color:#000; padding:3px 8px; border-radius:4px;">${inv.invoiceType === 'retail' ? 'تک فروشی' : 'عمده فروشی'}</span>
                    <span style="font-size:11px; background:${inv.isProfitCalculated ? '#2ecc71' : '#e67e22'}; color:#fff; padding:3px 8px; border-radius:4px;">${inv.isProfitCalculated ? '✅ سود محاسبه شده' : '⏳ در انتظار محاسبه'}</span>
                    ${gadsSourceBadge}
                    ${gadsExportBadge}
                    <span style="font-size:12px; color:#ecf0f1;">📅 صدور: ${createdDateStr} ${finalizedDateStr ? `| 🎯 نهایی: <strong>${finalizedDateStr}</strong>` : ''} ${inv.paid_at ? `| 💳 پرداخت: <strong dir="ltr">${escapeHtml(inv.paid_at)}</strong>` : ''}</span>
                </div>
                <div style="display:flex; align-items:center; flex-wrap:wrap; gap:10px; font-size:14px;">
                    <span>مشتری: <strong>${inv.customerName}</strong> (${inv.customerCountry || '-'})</span> | 
                    <span style="color: #a29bfe; font-weight: bold;">👤 فروشنده: ${sellerName}</span> | 
                    <span>مبلغ فاکتور: <strong style="color:#f1c40f;">${inv.grandTotal.toFixed(2)} ${inv.currency}</strong></span>
                    <select class="calc-source-select" data-id="${inv.id}" data-col="${inv.collectionName}" style="padding:4px 8px; border-radius:4px; border:1px solid #e67e22; background:#fdf2e9; font-family:inherit; font-size:12px; cursor:pointer;">
                        ${sourceOptions}
                    </select>
                    <select class="calc-order-type-select" data-id="${inv.id}" data-col="${inv.collectionName}" title="نوع خرید مشتری (تشخیص خودکار با قابلیت اصلاح دستی)" style="padding:4px 8px; border-radius:4px; border:1px solid #3498db; background:#ebf5fb; color:#1b4f72; font-weight:bold; font-family:inherit; font-size:12px; cursor:pointer;">
                        <option value="first" ${currentOrderType === 'first' ? 'selected' : ''}>🆕 خرید اول</option>
                        <option value="repeat" ${currentOrderType === 'repeat' ? 'selected' : ''}>🔁 خرید تکراری</option>
                    </select>
                    <select class="calc-status-select" data-id="${inv.id}" data-col="${inv.collectionName}" style="padding:4px 8px; border-radius:4px; border:none; background:${inv.status === 'نهایی' ? '#27ae60' : '#ecf0f1'}; color:${inv.status === 'نهایی' ? '#fff' : '#2c3e50'}; font-weight:bold; font-family:inherit; font-size:12px; cursor:pointer;">
                        ${statusOptions}
                    </select>
                </div>
            </div>
            <div class="inv-body">
                <table class="items-table">
                    <thead style="background:#ecf0f1;"><tr><th style="text-align:left;">محصول</th><th>تعداد</th><th>فروش (تکی)</th><th>خرید (تکی)</th></tr></thead>
                    <tbody>${itemsHTML}</tbody>
                </table>
                <div style="background:#fff; padding:15px; border:1px solid #ddd; border-radius:4px;">
                    
                    <div style="display:flex; justify-content:space-between; flex-wrap: wrap; gap: 15px; margin-bottom: 15px; border-bottom: 1px dashed #ccc; padding-bottom: 15px;">
                        <div style="flex:1;">
                            <div style="margin-bottom: 8px; font-size: 14px; color: #2980b9; font-weight: bold;">
                                📦 دریافتی از مشتری بابت ارسال در فاکتور: ${shippingCharged} ${inv.currency}
                            </div>
                            <label style="font-weight:bold; color: #2c3e50;">🚚 پرداختی واقعی شما بابت ارسال/کارگو:</label>
                            <br>
                            <input type="number" id="actual-ship-${inv.id}" class="live-calc-input" value="${inv.actualShippingCost || 0}" step="0.01" style="width:120px; padding:8px; margin-top:5px; border: 1px solid #ccc; border-radius: 4px;"> ${inv.currency}
                        </div>
                        <div style="flex:1; background: #f8f9fa; padding: 15px; border-radius: 6px; text-align: right; font-size: 14px;">
                            <p style="margin-bottom:5px;">🛒 سود کالاها: <span id="items-profit-${inv.id}" style="font-weight:bold;">0.00</span> ${inv.currency}</p>
                            <p style="margin-bottom:0;">📦 سود/زیان ارسال: <span id="shipping-profit-${inv.id}" style="font-weight:bold;">0.00</span> ${inv.currency}</p>
                            ${discount > 0 ? `<p style="color:#e74c3c; margin-top:5px; margin-bottom:0;">📉 تخفیف فاکتور: ${discount}${inv.currency}</p>` : ''}
                        </div>
                    </div>

                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                        <span style="font-weight:bold; font-size:18px;">
                            سود خالص نهایی: <span id="profit-display-${inv.id}">${inv.netProfit ? inv.netProfit.toFixed(2) : '0.00'}</span> ${inv.currency}
                            ${inv.currency !== '€' ? `<span style="font-size:13px; color:#7f8c8d; margin-right:8px;">(معادل یورو: <span id="profit-eur-${inv.id}">0.00</span> €)</span>` : ''}
                        </span>
                        <button class="btn-success save-profit-btn" data-id="${inv.id}" data-col="${inv.collectionName}" style="padding:10px 20px; border:none; border-radius:4px; cursor:pointer;">💾 تایید و ذخیره سود</button>
                    </div>
                </div>
            </div>
        `;
        calcList.appendChild(div);

        // رویداد تغییر منبع آشنایی مشتری مستقیماً در صفحه سود
        const sourceSelect = div.querySelector('.calc-source-select');
        sourceSelect.addEventListener('change', async (e) => {
            let newValue = e.target.value;
            if (newValue === 'add_new') {
                const customSource = prompt("لطفاً نام منبع جدید را وارد کنید (مثلاً: فیسبوک):");
                if (customSource && customSource.trim() !== '') {
                    newValue = customSource.trim();
                } else {
                    e.target.value = inv.leadSource || '';
                    return;
                }
            }
            try {
                e.target.disabled = true;
                await updateDoc(doc(db, inv.collectionName, inv.id), { leadSource: newValue });
                const invIndexRaw = allInvoicesRaw.findIndex(i => i.id === inv.id && i.collectionName === inv.collectionName);
                if (invIndexRaw > -1) allInvoicesRaw[invIndexRaw].leadSource = newValue;
                e.target.disabled = false;
                applyDateFilter();
            } catch (err) {
                alert("خطا در ثبت منبع آشنایی");
                e.target.disabled = false;
            }
        });

        // رویداد تغییر دستی نوع سفارش مشتری (خرید اول / خرید تکراری)
        const orderTypeSelect = div.querySelector('.calc-order-type-select');
        orderTypeSelect.addEventListener('change', async (e) => {
            const newOrderType = e.target.value;
            try {
                e.target.disabled = true;
                await updateDoc(doc(db, inv.collectionName, inv.id), { customer_order_type: newOrderType });
                const invIndexRaw = allInvoicesRaw.findIndex(i => i.id === inv.id && i.collectionName === inv.collectionName);
                if (invIndexRaw > -1) allInvoicesRaw[invIndexRaw].customer_order_type = newOrderType;
                inv.customer_order_type = newOrderType;
                e.target.disabled = false;
                updateGoogleAdsExportBar();
            } catch (err) {
                alert("خطا در ثبت نوع خرید مشتری");
                e.target.disabled = false;
            }
        });

        // رویداد تغییر وضعیت فاکتور (نهایی کردن مستقیم در صفحه سود + ثبت paid_at و بررسی اصلاح ادز)
        const statusSelect = div.querySelector('.calc-status-select');
        statusSelect.addEventListener('change', async (e) => {
            const newStatus = e.target.value;
            const prevStatus = inv.status;
            try {
                e.target.disabled = true;
                const updatePayload = { status: newStatus };

                if (newStatus === 'نهایی') {
                    if (prevStatus !== 'نهایی') {
                        updatePayload.finalizedAt = serverTimestamp();
                    }
                    if (prevStatus !== 'نهایی' || !inv.paid_at) {
                        const nowMs = Date.now();
                        updatePayload.paid_at = formatTurkeyDateTime(nowMs);
                        updatePayload.paid_at_ms = nowMs;
                    }
                    if (!inv.customer_order_type) {
                        updatePayload.customer_order_type = orderTypeSelect.value || detectCustomerOrderType(inv, allInvoicesRaw);
                    }
                    if (!inv.gads_export_status) {
                        updatePayload.gads_export_status = "not_exported";
                    }
                } else {
                    if (prevStatus === 'نهایی') {
                        updatePayload.paid_at = null;
                        updatePayload.paid_at_ms = null;
                    }
                    if (inv.gads_export_status === 'exported') {
                        updatePayload.gads_export_status = "needs_adjustment";
                    }
                }

                await updateDoc(doc(db, inv.collectionName, inv.id), updatePayload);
                const invIndexRaw = allInvoicesRaw.findIndex(i => i.id === inv.id && i.collectionName === inv.collectionName);
                if (invIndexRaw > -1) {
                    if (newStatus === 'نهایی' && allInvoicesRaw[invIndexRaw].status !== 'نهایی') {
                        allInvoicesRaw[invIndexRaw].finalizedAt = new Date();
                    }
                    allInvoicesRaw[invIndexRaw].status = newStatus;
                    if (updatePayload.paid_at !== undefined) {
                        allInvoicesRaw[invIndexRaw].paid_at = updatePayload.paid_at;
                        allInvoicesRaw[invIndexRaw].paid_at_ms = updatePayload.paid_at_ms;
                    }
                    if (updatePayload.customer_order_type) {
                        allInvoicesRaw[invIndexRaw].customer_order_type = updatePayload.customer_order_type;
                    }
                    if (updatePayload.gads_export_status) {
                        allInvoicesRaw[invIndexRaw].gads_export_status = updatePayload.gads_export_status;
                    }
                }
                e.target.disabled = false;
                applyDateFilter();
            } catch (err) {
                alert("خطا در تغییر وضعیت فاکتور");
                e.target.disabled = false;
            }
        });

        const updateLiveCalc = () => {
            let totalSalesGoods = 0;
            let totalCostGoods = 0;
            
            div.querySelectorAll('.item-cost-input').forEach((input, idx) => {
                const cost = parseFloat(input.value) || 0;
                const qty = parseFloat(inv.items[idx].qty) || 0;
                const price = parseFloat(inv.items[idx].price) || 0;
                totalSalesGoods += (price * qty);
                totalCostGoods += (cost * qty);
            });
            
            const actualShip = parseFloat(document.getElementById(`actual-ship-${inv.id}`).value) || 0;
            
            const itemsProfit = totalSalesGoods - totalCostGoods;
            const shippingProfit = shippingCharged - actualShip;
            const netProfit = itemsProfit + shippingProfit - discount; 

            document.getElementById(`items-profit-${inv.id}`).textContent = itemsProfit.toFixed(2);
            
            const shipProfEl = document.getElementById(`shipping-profit-${inv.id}`);
            shipProfEl.textContent = shippingProfit.toFixed(2);
            shipProfEl.style.color = shippingProfit < 0 ? '#e74c3c' : '#27ae60'; 
            
            const netProfEl = document.getElementById(`profit-display-${inv.id}`);
            netProfEl.textContent = netProfit.toFixed(2);
            netProfEl.style.color = netProfit < 0 ? '#e74c3c' : '#27ae60';

            const eurEl = document.getElementById(`profit-eur-${inv.id}`);
            if (eurEl) {
                eurEl.textContent = convertToEuro(netProfit, inv.currency).toFixed(2);
            }
        };

        div.querySelectorAll('.item-cost-input, .live-calc-input').forEach(inp => {
            inp.addEventListener('input', updateLiveCalc);
        });
        
        updateLiveCalc(); 

        const saveBtn = div.querySelector('.save-profit-btn');
        saveBtn.addEventListener('click', async () => {
            saveBtn.textContent = "⏳...";
            saveBtn.disabled = true;

            const updatedItems = [...inv.items];
            let totalCostOfGoods = 0;
            
            div.querySelectorAll('.item-cost-input').forEach(input => {
                const idx = input.dataset.idx;
                const cost = parseFloat(input.value) || 0;
                updatedItems[idx].costPrice = cost;
                totalCostOfGoods += (cost * updatedItems[idx].qty); 
            });

            const actualShip = parseFloat(document.getElementById(`actual-ship-${inv.id}`).value) || 0;
            const netProfit = inv.grandTotal - (totalCostOfGoods + actualShip);
            const netProfitEur = Number(convertToEuro(netProfit, inv.currency).toFixed(2));
            const selectedOrderType = orderTypeSelect ? orderTypeSelect.value : detectCustomerOrderType(inv, allInvoicesRaw);

            const updatePayload = {
                items: updatedItems,
                actualShippingCost: actualShip,
                costOfGoods: totalCostOfGoods,
                netProfit: netProfit,
                net_profit_eur: netProfitEur,
                customer_order_type: selectedOrderType,
                isProfitCalculated: true
            };

            // اگر فاکتور هنوز ثبت اولیه بود، با ذخیره سود خودکار نهایی شود و زمان پرداخت +03:00 را بگیرد
            const wasNotFinal = inv.status !== 'نهایی';
            if (wasNotFinal) {
                updatePayload.status = 'نهایی';
                updatePayload.finalizedAt = serverTimestamp();
                if (!inv.paid_at) {
                    const nowMs = Date.now();
                    updatePayload.paid_at = formatTurkeyDateTime(nowMs);
                    updatePayload.paid_at_ms = nowMs;
                }
            }

            // مدیریت وضعیت گزارش‌دهی به گوگل ادز و تشخیص تغییر مبلغ سود پس از گزارش
            if (!inv.gads_export_status) {
                updatePayload.gads_export_status = "not_exported";
            } else if (inv.gads_export_status === 'exported') {
                const prevExportedVal = inv.gads_exported_value_eur !== undefined
                    ? Number(inv.gads_exported_value_eur)
                    : Number(inv.net_profit_eur ?? 0);
                if (Math.abs(netProfitEur - prevExportedVal) > 0.009) {
                    updatePayload.gads_export_status = "needs_adjustment";
                }
            }

            try {
                await updateDoc(doc(db, inv.collectionName, inv.id), updatePayload);

                saveBtn.textContent = "✔️ ذخیره شد";
                
                const invIndexRaw = allInvoicesRaw.findIndex(i => i.id === inv.id && i.collectionName === inv.collectionName);
                if (invIndexRaw > -1) {
                    allInvoicesRaw[invIndexRaw].items = updatedItems;
                    allInvoicesRaw[invIndexRaw].actualShippingCost = actualShip;
                    allInvoicesRaw[invIndexRaw].netProfit = netProfit;
                    allInvoicesRaw[invIndexRaw].net_profit_eur = netProfitEur;
                    allInvoicesRaw[invIndexRaw].customer_order_type = selectedOrderType;
                    allInvoicesRaw[invIndexRaw].isProfitCalculated = true;
                    if (wasNotFinal) {
                        allInvoicesRaw[invIndexRaw].status = 'نهایی';
                        allInvoicesRaw[invIndexRaw].finalizedAt = new Date();
                    }
                    if (updatePayload.paid_at) {
                        allInvoicesRaw[invIndexRaw].paid_at = updatePayload.paid_at;
                        allInvoicesRaw[invIndexRaw].paid_at_ms = updatePayload.paid_at_ms;
                    }
                    if (updatePayload.gads_export_status) {
                        allInvoicesRaw[invIndexRaw].gads_export_status = updatePayload.gads_export_status;
                    }
                }
                
                setTimeout(() => {
                    applyDateFilter();
                }, 600);

            } catch (e) {
                alert("خطا در ذخیره اطلاعات.");
                saveBtn.disabled = false;
                saveBtn.textContent = "💾 تایید و ذخیره سود";
            }
        });
    });
}
