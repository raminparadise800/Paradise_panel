// retail.js
import { db, auth } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js";
import { collection, addDoc, doc, getDoc, updateDoc, setDoc, serverTimestamp, getDocs, query, where } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js";

// 🔴🔴 ایمیل مدیریت خود را بنویس 🔴🔴
const ADMIN_EMAIL = "ramin.paradise800@gmail.com"; 

// 🔥 ذخیره فوری دیتای ارسالی از سایت عمده قبل از ریدایرکت احتمالی لاگین 🔥
let pendingImportEncoded = null;
if (window.location.hash && window.location.hash.startsWith('#import=')) {
    pendingImportEncoded = window.location.hash.slice('#import='.length);
    if (pendingImportEncoded) {
        sessionStorage.setItem('pending_website_import', pendingImportEncoded);
    }
} else if (sessionStorage.getItem('pending_website_import')) {
    pendingImportEncoded = sessionStorage.getItem('pending_website_import');
}

let resolveAuthReady;
const authReadyPromise = new Promise((resolve) => { resolveAuthReady = resolve; });

onAuthStateChanged(auth, (user) => {
    if (user) {
        if (user.email.toLowerCase() === ADMIN_EMAIL.toLowerCase()) {
            document.getElementById('admin-panel-btn').style.display = 'flex';
        }
        resolveAuthReady(user);
    } else {
        window.location.href = "login.html";
    }
});

document.getElementById('current-date').textContent = new Date().toLocaleDateString('en-GB');

let generatedInvoiceNumber = 'INV-' + Math.floor(100000 + Math.random() * 900000);

const invoiceBody = document.getElementById('invoice-body');
const addRowBtn = document.getElementById('add-row-btn');
const saveExportBtn = document.getElementById('save-export-btn'); 
const shareBtn = document.getElementById('share-btn');
const shippingInput = document.getElementById('shipping-cost');
const sellerSelect = document.getElementById('salesperson-select');
const invoiceTypeSelect = document.getElementById('invoice-type');
const countrySelect = document.getElementById('cust-country');
const langSelector = document.getElementById('lang-selector');

let currentCurrency = "€";
const currencyCodes = { "€": "EUR", "£": "GBP", "$": "USD", "₺": "TRY" };

// وضعیت‌های مربوط به سفارش ورودی از سایت عمده و ردیابی گوگل ادز (فقط‌خواندنی)
let importedFromWebsite = false;
let importedWebsiteOrderId = null;
let importedOrderId = null;
let importedInitialCreatedAt = null;
let importedAttribution = null;
let importedConsent = null;
let existingProtectedFlags = null;
let shippingNeedsReview = false;

// 🔥 دیکشنری آپدیت شده با عبارت ارسال تا کارگو 🔥
const dictionary = {
    en: { invoice: "INVOICE", customer: "Customer", date: "Date:", seller: "Seller", desc: "Description", price: "Price", qty: "Quantity", total: "Total", subtotal: "TOTAL PRICE", grandtotal: "GRAND TOTAL", shipOpt: "Shipping Cost", cargoOpt: "Delivery to Cargo" },
    it: { invoice: "FATTURA", customer: "Cliente", date: "Data:", seller: "Azienda", desc: "Descrizione", price: "Prezzo", qty: "Quantità", total: "Totale", subtotal: "PREZZO TOTALE", grandtotal: "TOTALE GENERALE", shipOpt: "Costo di Spedizione", cargoOpt: "Consegna al Cargo" },
    es: { invoice: "FACTURA", customer: "Cliente", date: "Fecha:", seller: "Empresa", desc: "Descripción", price: "Precio", qty: "Cantidad", total: "Total", subtotal: "PRECIO TOTAL", grandtotal: "GRAN TOTAL", shipOpt: "Gastos de Envío", cargoOpt: "Entrega al Cargo" },
    ar: { invoice: "فاتورة", customer: "العميل", date: "التاريخ:", seller: "الشركة", desc: "الوصف", price: "السعر", qty: "الكمية", total: "المجموع", subtotal: "السعر الإجمالي", grandtotal: "المجموع الإجمالي", shipOpt: "تكلفة الشحن", cargoOpt: "التوصيل إلى مكتب الشحن" },
    fa: { invoice: "فاکتور فروش", customer: "خریدار", date: "تاریخ:", seller: "فروشنده", desc: "شرح کالا", price: "مبلغ واحد", qty: "تعداد", total: "مبلغ کل", subtotal: "جمع مبلغ کالاها", grandtotal: "مبلغ نهایی فاکتور", shipOpt: "هزینه ارسال", cargoOpt: "هزینه ارسال تا کارگو" }
};

const urlParams = new URLSearchParams(window.location.search);
let isEditMode = urlParams.get('edit') === 'true';
let editId = urlParams.get('id');
let editCol = urlParams.get('col');

function isNonEmptyObject(obj) {
    return obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).length > 0;
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&')
        .replace(/</g, '<')
        .replace(/>/g, '>')
        .replace(/"/g, '"');
}

// دیکد کردن UTF-8 Safe Base64 ارسالی از سایت عمده
function decodeWebsiteImport(encoded) {
    let base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) base64 += '=';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    const jsonStr = new TextDecoder().decode(bytes);
    return JSON.parse(jsonStr);
}

// نمایش بنر اطلاع‌رسانی بالای فاکتور (خارج از محدوده عکس‌برداری)
function showWebsiteBanner(bgColor, borderColor, textColor, htmlContent) {
    const oldBanner = document.getElementById('website-import-banner');
    if (oldBanner) oldBanner.remove();

    const invoiceCapture = document.getElementById('invoice-capture');
    const banner = document.createElement('div');
    banner.id = 'website-import-banner';
    banner.className = 'no-print';
    banner.style.cssText = `max-width: 850px; margin: 0 auto 15px auto; background: ${bgColor}; border: 2px solid ${borderColor}; color: ${textColor}; padding: 14px 18px; border-radius: 6px; direction: rtl; font-family: Tahoma, sans-serif; font-size: 13px; line-height: 1.8; box-shadow: 0 3px 8px rgba(0,0,0,0.08);`;
    banner.innerHTML = htmlContent;
    invoiceCapture.parentNode.insertBefore(banner, invoiceCapture);
}

function buildAttributionBadgeHtml(attr) {
    if (!isNonEmptyObject(attr)) return '';
    if (attr.gclid && String(attr.gclid).trim() !== '') {
        return ` <span style="display:inline-block; background:#e8f0fe; color:#1a73e8; border:1px solid #aecbfa; padding:1px 8px; border-radius:4px; font-size:11px; font-weight:bold; margin-right:6px;">📣 منبع: Google Ads</span>`;
    }
    if (attr.gbraid || attr.wbraid) {
        return ` <span style="display:inline-block; background:#fef7e0; color:#b06000; border:1px solid #fdd663; padding:1px 8px; border-radius:4px; font-size:11px; font-weight:bold; margin-right:6px;">📣 منبع: Google Ads (بدون GCLID)</span>`;
    }
    if (attr.utm_source) {
        return ` <span style="display:inline-block; background:#f1f3f4; color:#3c4043; border:1px solid #dadce0; padding:1px 8px; border-radius:4px; font-size:11px; font-weight:bold; margin-right:6px;">📣 منبع: ${escapeHtml(attr.utm_source)}</span>`;
    }
    return '';
}

// فعال‌سازی قفل ایمنی و چشمک‌زن قرمز برای هزینه ارسال
function activateShippingLock(prevShipping, currencySym) {
    shippingNeedsReview = true;
    shippingInput.value = '';
    shippingInput.dataset.baseValue = 0;
    shippingInput.dataset.baseCurrency = currentCurrency;

    if (!document.getElementById('ship-flash-style')) {
        const style = document.createElement('style');
        style.id = 'ship-flash-style';
        style.textContent = `
            @keyframes shipFlashRed {
                0%, 100% { border: 2px solid #e74c3c; background-color: #fdecea; box-shadow: 0 0 8px rgba(231, 76, 60, 0.7); }
                50% { border: 2px solid #c0392b; background-color: #ffffff; box-shadow: 0 0 2px rgba(231, 76, 60, 0.2); }
            }
            .shipping-locked-flash {
                animation: shipFlashRed 1s infinite !important;
                border-radius: 4px !important;
            }
        `;
        document.head.appendChild(style);
    }

    shippingInput.classList.add('shipping-locked-flash');

    const oldHint = document.getElementById('shipping-lock-hint');
    if (oldHint) oldHint.remove();

    const shipRow = shippingInput.closest('.total-row');
    if (shipRow && shipRow.parentNode) {
        const hint = document.createElement('div');
        hint.id = 'shipping-lock-hint';
        hint.className = 'no-print';
        hint.style.cssText = 'background: #fdecea; color: #c0392b; border: 1px solid #e74c3c; padding: 8px 12px; border-radius: 4px; font-size: 12px; font-weight: bold; margin-bottom: 6px; direction: rtl; text-align: right;';
        hint.innerHTML = `🚨 اقلام سفارش تغییر کرده است؛ هزینه ارسال را مجدداً محاسبه و وارد کنید! ${prevShipping > 0 ? `<br><span style="font-weight:normal; color:#7f8c8d;">(هزینه ارسال قبلی: ${prevShipping} ${currencySym})</span>` : ''}`;
        shipRow.parentNode.insertBefore(hint, shipRow);
    }

    const clearLock = () => {
        shippingNeedsReview = false;
        shippingInput.classList.remove('shipping-locked-flash');
        const hintEl = document.getElementById('shipping-lock-hint');
        if (hintEl) hintEl.remove();
        shippingInput.removeEventListener('input', clearLock);
    };
    shippingInput.addEventListener('input', clearLock);
}

// انتخاب هوشمند کشور (بدون حساسیت به حروف کوچک و بزرگ)
function setCountrySmart(countryName) {
    if (!countryName || !countryName.trim()) return;
    const normalized = countryName.trim().toLowerCase();
    let matchedValue = null;
    for (let opt of countrySelect.options) {
        if (opt.value.toLowerCase() === normalized) {
            matchedValue = opt.value;
            break;
        }
    }
    if (matchedValue) {
        countrySelect.value = matchedValue;
    } else {
        const opt = document.createElement('option');
        opt.value = countryName.trim();
        opt.textContent = countryName.trim();
        countrySelect.appendChild(opt);
        countrySelect.value = countryName.trim();
    }
}

async function handleWebsiteImport(encodedStr) {
    await authReadyPromise;

    let importData;
    try {
        importData = decodeWebsiteImport(encodedStr);
    } catch (err) {
        console.error("Error decoding website import:", err);
        alert("خطا در خواندن اطلاعات ارسالی از سایت عمده.");
        sessionStorage.removeItem('pending_website_import');
        document.getElementById('invoice-number').textContent = generatedInvoiceNumber;
        createRow(); createRow();
        return;
    }

    // پاک‌سازی کش و هش مرورگر بعد از خواندن موفق
    sessionStorage.removeItem('pending_website_import');
    if (window.location.hash.startsWith('#import=')) {
        history.replaceState(null, '', window.location.pathname + window.location.search);
    }

    importedFromWebsite = true;
    importedWebsiteOrderId = importData.websiteOrderId || importData.order_id || null;
    importedOrderId = importData.order_id || importData.websiteOrderId || null;
    importedInitialCreatedAt = importData.initial_created_at || null;
    importedAttribution = isNonEmptyObject(importData.attribution) ? importData.attribution : null;
    importedConsent = isNonEmptyObject(importData.consent) ? importData.consent : null;
    existingProtectedFlags = null;

    const targetInvoiceType = importData.invoiceType === 'retail' ? 'retail' : 'wholesale';
    const targetCol = targetInvoiceType === 'wholesale' ? "Wholesale_Invoices" : "Retail_Invoices";

    let existingActiveDoc = null;
    let existingFinalizedDoc = null;

    // بررسی وجود فاکتور قبلی با همین شناسه سفارش سایت (websiteOrderId یا order_id)
    const lookupMatches = new Map();
    try {
        if (importedWebsiteOrderId) {
            const q1 = query(collection(db, targetCol), where("websiteOrderId", "==", importedWebsiteOrderId));
            const snap1 = await getDocs(q1);
            snap1.forEach(d => lookupMatches.set(d.id, { id: d.id, ...d.data() }));
        }
        if (importedOrderId && importedOrderId !== importedWebsiteOrderId) {
            const q2 = query(collection(db, targetCol), where("order_id", "==", importedOrderId));
            const snap2 = await getDocs(q2);
            snap2.forEach(d => lookupMatches.set(d.id, { id: d.id, ...d.data() }));
        } else if (importedOrderId && lookupMatches.size === 0) {
            const q3 = query(collection(db, targetCol), where("order_id", "==", importedOrderId));
            const snap3 = await getDocs(q3);
            snap3.forEach(d => lookupMatches.set(d.id, { id: d.id, ...d.data() }));
        }

        lookupMatches.forEach(docData => {
            if (docData.status === 'نهایی') {
                existingFinalizedDoc = docData;
            } else if (docData.status !== 'کنسل شده') {
                existingActiveDoc = docData;
            }
        });
    } catch (err) {
        console.error("Error checking existing website order:", err);
    }

    // تنظیم ارز
    if (importData.currency && currencyCodes[importData.currency]) {
        currentCurrency = importData.currency;
    } else if (existingActiveDoc && existingActiveDoc.currency) {
        currentCurrency = existingActiveDoc.currency;
    }
    document.getElementById('currency-selector').value = currentCurrency;
    document.querySelectorAll('.cur-sym').forEach(el => el.textContent = currentCurrency);

    invoiceTypeSelect.value = targetInvoiceType;

    if (existingActiveDoc) {
        // 🔄 حالت آپدیت روی فاکتور ثبت‌اولیه قبلی با حفظ شماره فاکتور و محافظت کامل از داده‌های ردیابی قبلی
        isEditMode = true;
        editId = existingActiveDoc.id;
        editCol = targetCol;

        existingProtectedFlags = {
            hasOrderId: Boolean(existingActiveDoc.order_id),
            hasInitialCreatedAt: Boolean(existingActiveDoc.initial_created_at),
            hasAttribution: isNonEmptyObject(existingActiveDoc.attribution),
            hasConsent: isNonEmptyObject(existingActiveDoc.consent),
            hasExportStatus: Boolean(existingActiveDoc.gads_export_status)
        };

        const effectiveAttrForBadge = isNonEmptyObject(existingActiveDoc.attribution)
            ? existingActiveDoc.attribution
            : importedAttribution;

        saveExportBtn.textContent = "💾 بروزرسانی فاکتور و دریافت عکس";
        saveExportBtn.style.backgroundColor = "#f39c12";
        invoiceTypeSelect.disabled = true;
        invoiceTypeSelect.title = "در حالت ویرایش نمی‌توانید نوع فاکتور را بین تک و عمده تغییر دهید.";

        generatedInvoiceNumber = existingActiveDoc.invoiceNumber || generatedInvoiceNumber;
        document.getElementById('invoice-number').textContent = generatedInvoiceNumber;

        // حفظ فروشنده و اطلاعات مشتری قبلی در صورت خالی بودن از سمت سایت
        sellerSelect.value = existingActiveDoc.salespersonId || '';
        document.getElementById('cust-phone').value = importData.customerPhone || existingActiveDoc.customerPhone || '';
        document.getElementById('cust-name').value = importData.customerName || existingActiveDoc.customerName || '';
        document.getElementById('cust-address').value = importData.customerAddress || existingActiveDoc.customerAddress || '';
        setCountrySmart(importData.customerCountry || existingActiveDoc.customerCountry || '');

        // آماده‌سازی لیست مقایسه اقلام قبلی (برای جلوگیری از پاک شدن اقلام دستی واتساپ)
        const prevItemsSummary = (existingActiveDoc.items || []).map(it =>
            `• ${it.name} — تعداد: ${it.qty} × ${it.price} ${existingActiveDoc.currency || currentCurrency}`
        ).join('<br>');

        showWebsiteBanner(
            '#fff8e1', '#f39c12', '#7e5109',
            `<strong>🔄 حالت آپدیت سفارش سایت (شماره فاکتور: ${generatedInvoiceNumber})</strong>${buildAttributionBadgeHtml(effectiveAttrForBadge)}<br>
            اقلام جدول با تغییرات جدید سبد خرید سایت جایگزین شد (داده‌های ردیابی و رضایت قبلی بدون تغییر محافظت می‌شوند). اگر قبلاً کالایی را به صورت دستی از واتساپ به این فاکتور اضافه کرده بودید، قبل از ذخیره با لیست قبلی مقایسه کنید:
            <details style="margin-top:6px; background:#fff; padding:8px 10px; border-radius:4px; border:1px solid #f5cba7;">
                <summary style="cursor:pointer; font-weight:bold; color:#b9770e;">📋 مشاهده لیست اقلام قبلی این فاکتور (${(existingActiveDoc.items || []).length} قلم)</summary>
                <div style="margin-top:6px; font-size:12px; color:#444;">${prevItemsSummary || 'موردی ثبت نشده بود'}</div>
            </details>`
        );

        // قفل ایمنی هزینه ارسال
        activateShippingLock(parseFloat(existingActiveDoc.shippingCost) || 0, existingActiveDoc.currency || currentCurrency);

    } else {
        // 🆕 فاکتور جدید (چه اولین بار باشد، چه فاکتور قبلی نهایی شده باشد)
        document.getElementById('invoice-number').textContent = generatedInvoiceNumber;
        document.getElementById('cust-phone').value = importData.customerPhone || '';
        document.getElementById('cust-name').value = importData.customerName || '';
        document.getElementById('cust-address').value = importData.customerAddress || '';
        setCountrySmart(importData.customerCountry || '');

        const shipVal = parseFloat(importData.shippingCost) || 0;
        shippingInput.value = shipVal;
        shippingInput.dataset.baseValue = shipVal;
        shippingInput.dataset.baseCurrency = currentCurrency;

        if (existingFinalizedDoc) {
            showWebsiteBanner(
                '#fdecea', '#e74c3c', '#922b21',
                `<strong>⚠️ توجه: فاکتور قبلی این لینک (شماره ${existingFinalizedDoc.invoiceNumber}) قبلاً «نهایی» شده است!</strong>${buildAttributionBadgeHtml(importedAttribution)}<br>
                برای جلوگیری از خراب شدن حسابداری ماه‌های قبل، این سفارش به صورت یک <strong>فاکتور جدید (${generatedInvoiceNumber})</strong> باز شده است. لطفاً فروشنده و هزینه ارسال را وارد کنید.`
            );
        } else {
            showWebsiteBanner(
                '#eafaf1', '#27ae60', '#196f3d',
                `<strong>🌐 سفارش ورودی از سایت عمده (بارگذاری خودکار انجام شد)</strong>${buildAttributionBadgeHtml(importedAttribution)}<br>
                لطفاً <strong>فروشنده</strong>، مشخصات مشتری (در صورت ناقص بودن) و <strong>هزینه ارسال</strong> را بررسی و وارد کرده و روی «ثبت نهایی و دریافت عکس» کلیک کنید.`
            );
        }
    }

    // پر کردن ردیف‌های محصولات از سایت
    invoiceBody.innerHTML = '';
    if (importData.items && importData.items.length > 0) {
        importData.items.forEach(item => {
            const tr = createRow();
            const nameInp = tr.querySelector('.item-name');
            const priceInp = tr.querySelector('.item-price');
            const qtyInp = tr.querySelector('.item-qty');
            const weightInp = tr.querySelector('.item-weight');

            nameInp.value = item.name || '';
            nameInp.dataset.baseText = item.name || '';

            const pVal = parseFloat(item.price) || 0;
            priceInp.value = pVal;
            priceInp.dataset.baseValue = pVal;
            priceInp.dataset.baseCurrency = currentCurrency;

            qtyInp.value = parseFloat(item.qty) || 0;
            weightInp.value = parseFloat(item.weight) || 0;
        });
    } else {
        createRow(); createRow();
    }

    calculateTotals();

    // اگر کشور ایران باشد، خودکار به فارسی تغییر کند
    if (countrySelect.value === "Iran") {
        langSelector.value = "fa";
        setTimeout(() => {
            langSelector.dispatchEvent(new Event('change'));
        }, 300);
    }
}

async function init() {
    await loadSellers();
    await loadCountries();

    if (isEditMode) {
        saveExportBtn.textContent = "💾 بروزرسانی فاکتور و دریافت عکس";
        saveExportBtn.style.backgroundColor = "#f39c12"; 
        invoiceTypeSelect.disabled = true; 
        invoiceTypeSelect.title = "در حالت ویرایش نمی‌توانید نوع فاکتور را بین تک و عمده تغییر دهید.";

        try {
            const docSnap = await getDoc(doc(db, editCol, editId));
            if (docSnap.exists()) {
                const data = docSnap.data();
                
                generatedInvoiceNumber = data.invoiceNumber || generatedInvoiceNumber;
                document.getElementById('invoice-number').textContent = generatedInvoiceNumber;
                document.getElementById('cust-phone').value = data.customerPhone || '';
                document.getElementById('cust-name').value = data.customerName || '';
                document.getElementById('cust-country').value = data.customerCountry || '';
                document.getElementById('cust-address').value = data.customerAddress || '';
                invoiceTypeSelect.value = data.invoiceType || '';
                sellerSelect.value = data.salespersonId || '';
                
                currentCurrency = data.currency || '€';
                document.getElementById('currency-selector').value = currentCurrency;
                document.querySelectorAll('.cur-sym').forEach(el => el.textContent = currentCurrency);

                shippingInput.value = data.shippingCost || 0;
                shippingInput.dataset.baseValue = data.shippingCost || 0;
                shippingInput.dataset.baseCurrency = currentCurrency;

                // نمایش نشانگر کوچک مدیریتی (خارج از تصویر فاکتور) در صورت وجود ردیابی تبلیغاتی
                if (isNonEmptyObject(data.attribution)) {
                    showWebsiteBanner(
                        '#eef5ff', '#3498db', '#1b4f72',
                        `<strong>📌 اطلاعات مدیریتی سفارش:</strong> ${data.order_id ? `کد سفارش: <strong>${escapeHtml(data.order_id)}</strong>` : ''}${buildAttributionBadgeHtml(data.attribution)} <span style="font-size:11px; color:#555;">(فقط‌خواندنی — روی تصویر فاکتور مشتری چاپ نمی‌شود)</span>`
                    );
                }

                invoiceBody.innerHTML = ''; 
                
                if(data.items && data.items.length > 0) {
                    data.items.forEach(item => {
                        const tr = createRow();
                        tr.querySelector('.item-name').value = item.name || '';
                        tr.querySelector('.item-price').value = item.price || 0;
                        tr.querySelector('.item-qty').value = item.qty || 0;
                        tr.querySelector('.item-weight').value = item.weight || 0;
                        tr.querySelector('.item-ship-discount').value = item.shipDiscount || 0;
                        
                        tr.querySelector('.item-price').dataset.baseValue = item.price || 0;
                        tr.querySelector('.item-ship-discount').dataset.baseValue = item.shipDiscount || 0;
                    });
                } else {
                    createRow(); createRow();
                }
                calculateTotals();

                // 🔥 فیکس مشکل لود شدن حالت ویرایش برای ایران 🔥
                if (data.customerCountry === "Iran") {
                    langSelector.value = "fa";
                    setTimeout(() => {
                        langSelector.dispatchEvent(new Event('change'));
                    }, 300);
                }

            } else {
                alert("فاکتور مورد نظر پیدا نشد!");
            }
        } catch (error) {
            console.error("Error fetching invoice", error);
        }
    } else if (pendingImportEncoded) {
        // 🌐 اجرای انتقال هوشمند از سایت عمده
        await handleWebsiteImport(pendingImportEncoded);
    } else {
        document.getElementById('invoice-number').textContent = generatedInvoiceNumber;
        createRow(); createRow();
    }
}

async function loadSellers() {
    try {
        const querySnapshot = await getDocs(collection(db, "Salespersons"));
        querySnapshot.forEach((doc) => {
            const opt = document.createElement('option');
            opt.value = doc.id; opt.textContent = doc.data().name;
            sellerSelect.appendChild(opt);
        });
    } catch (e) { console.error(e); }
}

async function loadCountries() {
    try {
        const querySnapshot = await getDocs(collection(db, "Countries"));
        querySnapshot.forEach((doc) => {
            const opt = document.createElement('option');
            opt.value = doc.data().name; opt.textContent = doc.data().name;
            countrySelect.appendChild(opt);
        });
    } catch (e) { console.error(e); }
}

document.getElementById('add-country-btn').addEventListener('click', async () => {
    const newCountry = prompt("نام کشور جدید را به انگلیسی وارد کنید:");
    if(newCountry && newCountry.trim() !== "") {
        await addDoc(collection(db, "Countries"), { name: newCountry.trim() });
        const opt = document.createElement('option');
        opt.value = newCountry.trim(); opt.textContent = newCountry.trim();
        countrySelect.appendChild(opt);
        countrySelect.value = newCountry.trim();
    }
});

// 🔥 موتور تشخیص هوشمند انتخاب ایران در ثبت جدید 🔥
countrySelect.addEventListener('change', (e) => {
    if(e.target.value === "Iran") {
        langSelector.value = "fa";
        langSelector.dispatchEvent(new Event('change'));
    }
});

function saveBaseState(e) { e.target.dataset.baseValue = e.target.value; e.target.dataset.baseCurrency = currentCurrency; }
function saveBaseText(e) { e.target.dataset.baseText = e.target.value; }

shippingInput.dataset.baseValue = 0; shippingInput.dataset.baseCurrency = currentCurrency;
shippingInput.addEventListener('input', saveBaseState);

function calculateTotals() {
    let subTotal = 0; 
    let totalWeight = 0;
    let totalShipDiscount = 0;

    document.querySelectorAll('#invoice-body tr').forEach(row => {
        const price = parseFloat(row.querySelector('.item-price').value) || 0;
        const qty = parseFloat(row.querySelector('.item-qty').value) || 0;
        const weight = parseFloat(row.querySelector('.item-weight').value) || 0;
        const shipDiscount = parseFloat(row.querySelector('.item-ship-discount').value) || 0;

        const rowTotal = price * qty;
        row.querySelector('.row-total').textContent = rowTotal.toFixed(2);
        
        subTotal += rowTotal; 
        totalWeight += (weight * qty);
        totalShipDiscount += (shipDiscount * qty);
    });

    const shipping = parseFloat(shippingInput.value) || 0;
    const grandTotal = subTotal + shipping;

    document.getElementById('sub-total').textContent = subTotal.toFixed(2);
    document.getElementById('grand-total').textContent = grandTotal.toFixed(2);
    document.getElementById('total-weight-display').textContent = totalWeight;
    document.getElementById('total-ship-discount-display').textContent = totalShipDiscount.toFixed(2);
}

shippingInput.addEventListener('input', calculateTotals);

function createRow() {
    const tr = document.createElement('tr');
    tr.innerHTML = `
        <td><input type="text" class="item-name" placeholder="e.g. Shoes"></td>
        <td><span class="cur-sym" style="font-size:14px;">${currentCurrency}</span> <input type="number" class="item-price" placeholder="0" style="width:70%;"></td>
        <td><input type="number" class="item-qty" placeholder="0"></td>
        <td style="font-weight:bold;"><span class="cur-sym">${currentCurrency}</span> <span class="row-total">0.00</span></td>
        <td class="no-print" style="background: #ecf0f1;"><input type="number" class="item-weight" placeholder="0" style="width:100%;"></td>
        <td class="no-print" style="background: #e8f8f5;"><input type="number" class="item-ship-discount" placeholder="0" style="width:100%;"></td>
        <td class="no-print"><button class="btn-danger remove-row" style="padding:4px 8px; border:none; border-radius:4px; color:white; cursor:pointer;">X</button></td>
    `;
    invoiceBody.appendChild(tr);

    const priceInput = tr.querySelector('.item-price');
    const nameInput = tr.querySelector('.item-name');
    const shipDiscInput = tr.querySelector('.item-ship-discount');
    
    priceInput.dataset.baseValue = 0; priceInput.dataset.baseCurrency = currentCurrency;
    shipDiscInput.dataset.baseValue = 0; shipDiscInput.dataset.baseCurrency = currentCurrency;

    nameInput.addEventListener('input', saveBaseText); 
    priceInput.addEventListener('input', saveBaseState);
    shipDiscInput.addEventListener('input', saveBaseState);
    
    tr.querySelectorAll('input').forEach(input => input.addEventListener('input', calculateTotals));
    tr.querySelector('.remove-row').addEventListener('click', () => { tr.remove(); calculateTotals(); });
    return tr;
}

addRowBtn.addEventListener('click', createRow);

langSelector.addEventListener('change', async (e) => {
    const lang = e.target.value;
    const dict = dictionary[lang];
    if(!dict) return;

    document.getElementById('lbl-invoice').textContent = dict.invoice;
    document.getElementById('lbl-customer').textContent = dict.customer;
    document.getElementById('lbl-date').textContent = dict.date;
    document.getElementById('lbl-seller').textContent = dict.seller;
    document.getElementById('lbl-desc').textContent = dict.desc;
    document.getElementById('lbl-price').textContent = dict.price;
    document.getElementById('lbl-qty').textContent = dict.qty;
    document.getElementById('lbl-total').textContent = dict.total;
    document.getElementById('lbl-subtotal').textContent = dict.subtotal;
    document.getElementById('lbl-grandtotal').textContent = dict.grandtotal;

    // ترجمه گزینه‌های منوی شیپینگ (ارسال)
    const shipSelect = document.getElementById('shipping-type');
    if (shipSelect) {
        shipSelect.options[0].text = dict.shipOpt;
        shipSelect.options[1].text = dict.cargoOpt;
    }

    const captureDiv = document.getElementById('invoice-capture');
    // برای عربی و فارسی راست‌چین شود
    if(lang === 'ar' || lang === 'fa') { 
        captureDiv.style.direction = 'rtl'; 
        captureDiv.style.textAlign = 'right'; 
        // استثنا برای تاریخ تا همچنان میلادی بماند
        document.getElementById('current-date').style.direction = 'ltr'; 
        document.getElementById('current-date').style.display = 'inline-block';
    } else { 
        captureDiv.style.direction = 'ltr'; 
        captureDiv.style.textAlign = 'left'; 
    }

    const items = document.querySelectorAll('.item-name');
    if (lang === 'en') {
        items.forEach(input => { if(input.dataset.baseText) input.value = input.dataset.baseText; });
        return;
    }

    const originalBtnText = saveExportBtn.textContent;
    saveExportBtn.textContent = "⏳ در حال ترجمه...";
    saveExportBtn.disabled = true;

    try {
        for(let input of items) {
            let textToTranslate = input.dataset.baseText || input.value;
            if(textToTranslate.trim() !== '') {
                const res = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(textToTranslate)}&langpair=en|${lang}`);
                const data = await res.json();
                if(data.responseData && data.responseData.translatedText) input.value = data.responseData.translatedText;
            }
        }
    } catch(e) { console.error("Translation Error", e); } 
    finally { saveExportBtn.textContent = originalBtnText; saveExportBtn.disabled = false; }
});

document.getElementById('currency-selector').addEventListener('change', async (e) => {
    const newCurrency = e.target.value;
    if (newCurrency === currentCurrency) return;

    const originalBtnText = saveExportBtn.textContent;
    saveExportBtn.textContent = "⏳ در حال دریافت نرخ...";
    saveExportBtn.disabled = true;

    try {
        const response = await fetch(`https://open.er-api.com/v6/latest/USD`);
        const data = await response.json();
        const rates = data.rates;
        const getRate = (fromCurrSym, toCurrSym) => rates[currencyCodes[toCurrSym]] / rates[currencyCodes[fromCurrSym]];

        const convertInput = (input) => {
            let baseVal = parseFloat(input.dataset.baseValue) || 0;
            if (baseVal === 0) return;
            let baseCurr = input.dataset.baseCurrency || currentCurrency;

            if (baseCurr === newCurrency) {
                input.value = baseVal;
            } else {
                let rate = getRate(baseCurr, newCurrency);
                let exactValue = baseVal * rate;
                input.value = (Math.ceil(exactValue * 2) / 2).toFixed(2);
            }
        };

        document.querySelectorAll('.item-price').forEach(input => convertInput(input));
        document.querySelectorAll('.item-ship-discount').forEach(input => convertInput(input));
        convertInput(shippingInput); 

        currentCurrency = newCurrency;
        document.querySelectorAll('.cur-sym').forEach(el => el.textContent = currentCurrency);
        calculateTotals();

    } catch (error) { alert("خطا در شبکه."); e.target.value = currentCurrency; } 
    finally { saveExportBtn.textContent = originalBtnText; saveExportBtn.disabled = false; }
});

saveExportBtn.addEventListener('click', async () => {
    const phone = document.getElementById('cust-phone').value;
    const name = document.getElementById('cust-name').value || "Unknown";
    const country = countrySelect.value;
    const salespersonId = sellerSelect.value;
    const invoiceType = invoiceTypeSelect.value;
    
    if (!invoiceType || !salespersonId || !phone || !country) {
        return alert("اخطار: وارد کردن 'شماره تماس'، 'کشور'، 'نوع فاکتور' و 'فروشنده' الزامی است.");
    }

    // قفل ایمنی: اگر هزینه ارسال پس از آپدیت سایت هنوز بررسی نشده، تاییدیه بگیر
    if (shippingNeedsReview) {
        const confirmZeroShip = confirm("⚠️ هشدار ایمنی: اقلام سفارش از سایت تغییر کرده و هنوز هزینه ارسال جدید وارد نشده است (مقدار فعلی: 0).\n\nآیا مطمئن هستید که هزینه ارسال باید 0 باشد؟");
        if (!confirmZeroShip) {
            shippingInput.focus();
            return;
        }
    }

    const items = [];
    document.querySelectorAll('#invoice-body tr').forEach(row => {
        const itemName = row.querySelector('.item-name').value;
        if(itemName) {
            items.push({
                name: itemName,
                weight: parseFloat(row.querySelector('.item-weight').value) || 0,
                shipDiscount: parseFloat(row.querySelector('.item-ship-discount').value) || 0,
                price: parseFloat(row.querySelector('.item-price').value) || 0,
                qty: parseFloat(row.querySelector('.item-qty').value) || 0,
                total: parseFloat(row.querySelector('.row-total').textContent)
            });
        }
    });

    saveExportBtn.textContent = "⏳ در حال پردازش...";
    saveExportBtn.disabled = true;

    const collectionName = invoiceType === 'wholesale' ? "Wholesale_Invoices" : "Retail_Invoices";
    const totalWeight = parseFloat(document.getElementById('total-weight-display').textContent);
    const totalShipDiscount = parseFloat(document.getElementById('total-ship-discount-display').textContent);

    const invoicePayload = {
        invoiceType: invoiceType, customerName: name, customerPhone: phone, customerCountry: country,
        customerAddress: document.getElementById('cust-address').value, salespersonId: salespersonId, 
        salespersonName: sellerSelect.options[sellerSelect.selectedIndex].text,
        currency: currentCurrency, items: items, 
        totalWeight: totalWeight, 
        totalShipDiscountGuide: totalShipDiscount,
        shippingCost: parseFloat(shippingInput.value) || 0, discount: 0, 
        grandTotal: parseFloat(document.getElementById('grand-total').textContent)
    };

    // افزودن فیلدهای سفارش سایت و ردیابی گوگل ادز با محافظت کامل هنگام آپدیت
    if (importedFromWebsite) {
        invoicePayload.fromWebsite = true;
        if (importedWebsiteOrderId) {
            invoicePayload.websiteOrderId = importedWebsiteOrderId;
        }
        if (isEditMode && existingProtectedFlags) {
            // هنگام آپدیت فاکتور قبلی، فقط در صورتی فیلد ردیابی اضافه شود که قبلاً روی سند وجود نداشته باشد
            if (!existingProtectedFlags.hasOrderId && importedOrderId) {
                invoicePayload.order_id = importedOrderId;
            }
            if (!existingProtectedFlags.hasInitialCreatedAt && importedInitialCreatedAt) {
                invoicePayload.initial_created_at = importedInitialCreatedAt;
            }
            if (!existingProtectedFlags.hasAttribution && importedAttribution) {
                invoicePayload.attribution = importedAttribution;
            }
            if (!existingProtectedFlags.hasConsent && importedConsent) {
                invoicePayload.consent = importedConsent;
            }
            if (!existingProtectedFlags.hasExportStatus) {
                invoicePayload.gads_export_status = "not_exported";
            }
        } else if (!isEditMode) {
            if (importedOrderId) invoicePayload.order_id = importedOrderId;
            if (importedInitialCreatedAt) invoicePayload.initial_created_at = importedInitialCreatedAt;
            if (importedAttribution) invoicePayload.attribution = importedAttribution;
            if (importedConsent) invoicePayload.consent = importedConsent;
        }
    }

    try {
        if (isEditMode) {
            invoicePayload.lastEdited = serverTimestamp();
            await updateDoc(doc(db, editCol, editId), invoicePayload);
        } else {
            invoicePayload.invoiceNumber = generatedInvoiceNumber;
            invoicePayload.status = "ثبت اولیه";
            invoicePayload.gads_export_status = "not_exported";
            invoicePayload.timestamp = serverTimestamp();
            await addDoc(collection(db, collectionName), invoicePayload);
        }
        
        await setDoc(doc(db, "Customers", phone), { name: name, phone: phone, country: country, lastUpdate: serverTimestamp() }, { merge: true });
        
        const invoiceElement = document.getElementById('invoice-capture');
        const printLabel = document.getElementById('print-shipping-label');
        printLabel.textContent = document.getElementById('shipping-type').options[document.getElementById('shipping-type').selectedIndex].text;
        printLabel.style.display = 'inline-block';
        
        // 🔥 عملیات تبدیل تمام ورودی‌ها به متن ثابت برای عکس‌برداری 🔥
        const inputs = invoiceElement.querySelectorAll('input, select');
        const spans = [];
        inputs.forEach(input => {
            if(!input.classList.contains('no-print') && input.type !== 'hidden') {
                const span = document.createElement('span');
                span.textContent = input.value || ''; 
                span.style.cssText = 'font-weight:bold; font-size:14px;';
                
                // 🔥 فیکس: قفل کردن جهت شماره تماس هنگام عکس گرفتن 🔥
                if(input.id === 'cust-phone') {
                    span.setAttribute('dir', 'ltr');
                    span.style.display = 'inline-block';
                    span.style.textAlign = 'left';
                    span.style.unicodeBidi = 'plaintext';
                } 
                else if(input.classList.contains('item-name')) {
                    span.style.textAlign = 'left';
                } 
                else if(input.id === 'shipping-cost') {
                    span.style.display = 'inline-block';
                    span.style.width = '90px';
                    span.style.textAlign = 'center';
                }
                
                input.parentNode.insertBefore(span, input);
                input.style.display = 'none';
                spans.push({input, span});
            }
        });

        invoiceElement.classList.add('print-mode');

        html2canvas(invoiceElement, { 
            scale: 2, 
            useCORS: true, 
            backgroundColor: "#ffffff",
            windowWidth: 850, 
            width: 850
        }).then(canvas => {
            canvas.toBlob(async (blob) => {
                const fileName = `${generatedInvoiceNumber}-${name}.png`;
                const file = new File([blob], fileName, { type: 'image/png' });
                
                const link = document.createElement('a');
                link.download = fileName; link.href = URL.createObjectURL(blob); link.click();
                
                // 🔥 برگرداندن به حالت اول بعد از عکس گرفتن 🔥
                invoiceElement.classList.remove('print-mode');
                printLabel.style.display = 'none';
                spans.forEach(item => { item.span.remove(); item.input.style.display = ''; });

                saveExportBtn.style.display = 'none'; shareBtn.style.display = 'block';

                shareBtn.onclick = async () => {
                    if (navigator.canShare && navigator.canShare({ files: [file] })) {
                        try { await navigator.share({ files: [file], title: 'Invoice' }); window.location.href = isEditMode ? 'history.html' : 'retail.html'; } catch (error) { console.log(error); }
                    } else { alert("ذخیره شد."); window.location.href = isEditMode ? 'history.html' : 'retail.html'; }
                };
            }, 'image/png');
        });

    } catch (e) { console.error(e); alert("خطا در ارتباط با دیتابیس."); saveExportBtn.disabled = false; }
});

init();
