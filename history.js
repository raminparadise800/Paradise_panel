// history.js
import { db, auth } from './firebase-config.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js";
import { collection, getDocs, doc, deleteDoc, updateDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js";

// 🔴🔴🔴 ایمیل مدیریت خود را بنویس 🔴🔴🔴
const ADMIN_EMAIL = "ramin.paradise800@gmail.com"; 

const historyBody = document.getElementById('history-body');
const searchInput = document.getElementById('search-input');
const filterType = document.getElementById('filter-type');

let allInvoices = [];
let isAdmin = false;

const labels = ["ثبت اولیه", "نهایی", "کنسل شده"];
// منابع پیش‌فرض بازاریابی
const baseLeadSources = ["اینستاگرام", "گوگل", "تلگرام", "تیک‌تاک", "یوتیوب", "قدیمی", "معرفی"];

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&')
        .replace(/</g, '<')
        .replace(/>/g, '>')
        .replace(/"/g, '"');
}

// فرمت دقیق زمان به وقت استاندارد ترکیه (+03:00) مستقل از تایم‌زون دستگاه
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

// نرمال‌سازی شماره تماس (فقط ارقام، بدون فاصله، + و خط تیره + یکسان‌سازی پیش‌شماره 00)
function normalizePhone(phone) {
    return String(phone || '').replace(/\D/g, '').replace(/^00/, '');
}

// تشخیص خودکار خرید اول در برابر خرید تکراری بر اساس فاکتورهای پرداخت‌شده قبلی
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

onAuthStateChanged(auth, (user) => {
    if (user) {
        if (user.email.toLowerCase() === ADMIN_EMAIL.toLowerCase()) isAdmin = true;
        loadInvoices();
    } else window.location.href = "login.html";
});

async function loadInvoices() {
    historyBody.innerHTML = '<tr><td colspan="10" style="text-align:center;">در حال بارگذاری...</td></tr>';
    allInvoices = [];
    try {
        const retailSnap = await getDocs(collection(db, "Retail_Invoices"));
        retailSnap.forEach(doc => allInvoices.push({ id: doc.id, collectionName: "Retail_Invoices", ...doc.data() }));

        const wholesaleSnap = await getDocs(collection(db, "Wholesale_Invoices"));
        wholesaleSnap.forEach(doc => allInvoices.push({ id: doc.id, collectionName: "Wholesale_Invoices", ...doc.data() }));

        allInvoices.sort((a, b) => (b.timestamp?.toMillis() || 0) - (a.timestamp?.toMillis() || 0));
        renderTable(allInvoices);
    } catch (e) { historyBody.innerHTML = '<tr><td colspan="10" style="text-align:center; color: red;">خطا در ارتباط با سرور</td></tr>'; }
}

function renderTable(data) {
    historyBody.innerHTML = '';
    if (data.length === 0) return historyBody.innerHTML = '<tr><td colspan="10" style="text-align:center;">موردی یافت نشد.</td></tr>';

    // استخراج منابع جدیدی که قبلا در دیتابیس ثبت شده‌اند تا به لیست پیش‌فرض اضافه شوند
    const dynamicSources = new Set(baseLeadSources);
    allInvoices.forEach(inv => {
        if (inv.leadSource && inv.leadSource.trim() !== '') {
            dynamicSources.add(inv.leadSource);
        }
    });
    const finalSourcesList = Array.from(dynamicSources);

    data.forEach(inv => {
        const tr = document.createElement('tr');
        const dateStr = inv.timestamp ? new Date(inv.timestamp.toDate()).toLocaleDateString('en-GB') : '-';
        
        // دکمه ویرایش (قابل دسترسی برای حسابدار و مدیر)
        const editBtn = `<a href="retail.html?edit=true&id=${inv.id}&col=${inv.collectionName}" class="btn-small" style="background:#f39c12; padding:6px 10px; color:white; text-decoration:none; border-radius:4px; margin-left:5px;">ویرایش</a>`;
        const delBtn = isAdmin ? `<button class="btn-small del-btn" data-id="${inv.id}" data-col="${inv.collectionName}" style="background:#e74c3c; padding:6px 10px;">حذف</button>` : '';
        const actionBtns = isAdmin ? editBtn + delBtn : editBtn;

        const weightDisplay = inv.totalWeight ? `${inv.totalWeight}` : '0';
        const sellerName = inv.salespersonName || '-'; 

        // نشان اختصاصی برای سفارش‌های ورودی از سایت عمده و گوگل ادز
        const webBadge = inv.fromWebsite
            ? `<br><span style="display:inline-block; margin-top:4px; background:#e8f8f5; color:#16a085; border:1px solid #1abc9c; font-size:11px; padding:2px 6px; border-radius:4px; font-weight:bold;">🌐 سفارش سایت</span>`
            : '';

        const gadsSourceBadge = (inv.attribution && inv.attribution.gclid)
            ? `<br><span style="display:inline-block; margin-top:3px; background:#e8f0fe; color:#1a73e8; border:1px solid #aecbfa; font-size:10px; padding:1px 6px; border-radius:4px; font-weight:bold;">📣 Google Ads</span>`
            : '';

        let gadsExportBadge = '';
        if (inv.gads_export_status === 'exported') {
            gadsExportBadge = `<br><span style="display:inline-block; margin-top:3px; background:#eafaf1; color:#1e8449; border:1px solid #a9dfbf; font-size:10px; padding:1px 6px; border-radius:4px; font-weight:bold;">✅ گزارش‌شده به ادز</span>`;
        } else if (inv.gads_export_status === 'needs_adjustment') {
            const adjDetail = inv.status === 'کنسل شده'
                ? 'لغو شده'
                : (inv.net_profit_eur !== undefined ? `سود جدید: ${Number(inv.net_profit_eur).toFixed(2)} €` : 'تغییر وضعیت');
            gadsExportBadge = `<br><span style="display:inline-block; margin-top:3px; background:#fdecea; color:#c0392b; border:1px solid #e74c3c; font-size:10px; padding:2px 6px; border-radius:4px; font-weight:bold;">⚠️ نیاز به اصلاح ادز (${adjDetail})</span>`;
        }

        let statusOptions = '';
        labels.forEach(lbl => {
            statusOptions += `<option value="${lbl}" ${inv.status === lbl ? 'selected' : ''}>${lbl}</option>`;
        });

        const currentOrderType = inv.customer_order_type || detectCustomerOrderType(inv, allInvoices);

        // ساخت لیست کشویی منابع جذب مشتری
        let sourceOptions = `<option value="">انتخاب...</option>`;
        finalSourcesList.forEach(src => {
            sourceOptions += `<option value="${src}" ${inv.leadSource === src ? 'selected' : ''}>${src}</option>`;
        });
        sourceOptions += `<option value="add_new" style="background:#f1f2f6; font-weight:bold; color:#2980b9;">➕ منبع جدید...</option>`;

        tr.innerHTML = `
            <td style="font-weight: bold; color: #2980b9;">${inv.invoiceNumber || '-'}${inv.order_id ? `<div style="font-size:10px; color:#7f8c8d; font-weight:normal;">${escapeHtml(inv.order_id)}</div>` : ''}${webBadge}${gadsSourceBadge}${gadsExportBadge}</td>
            <td>${dateStr}</td>
            <td><strong>${inv.customerName || 'Unknown'}</strong><br><span style="font-size:12px; color:#7f8c8d;">${inv.customerPhone}</span></td>
            <td>${inv.customerCountry || '-'}</td>
            <td style="font-weight: bold; color:#8e44ad;">${sellerName}</td>
            <td style="color: #d35400; font-weight: bold;">${weightDisplay}</td>
            <td>
                <select class="source-select" data-id="${inv.id}" data-col="${inv.collectionName}" style="background: #fdf2e9; border: 1px solid #e67e22;">
                    ${sourceOptions}
                </select>
            </td>
            <td>
                <select class="status-select ${inv.status === 'نهایی' ? 'status-نهایی' : ''}" data-id="${inv.id}" data-col="${inv.collectionName}" title="${inv.paid_at ? 'زمان پرداخت: ' + escapeHtml(inv.paid_at) : ''}">
                    ${statusOptions}
                </select>
                <div style="margin-top:4px;">
                    <select class="order-type-select" data-id="${inv.id}" data-col="${inv.collectionName}" style="padding:2px 4px; font-size:11px; border-radius:4px; border:1px solid #dcdde1; background:#f8f9fa; color:#2c3e50; font-family:Tahoma; cursor:pointer; width:100%;">
                        <option value="first" ${currentOrderType === 'first' ? 'selected' : ''}>🆕 خرید اول</option>
                        <option value="repeat" ${currentOrderType === 'repeat' ? 'selected' : ''}>🔁 خرید تکراری</option>
                    </select>
                </div>
            </td>
            <td style="font-weight:bold; color:#27ae60;">${inv.grandTotal.toFixed(2)} ${inv.currency}</td>
            <td style="text-align: center;">${actionBtns}</td>
        `;
        historyBody.appendChild(tr);
    });

    // رویداد تغییر وضعیت فاکتور (همراه با ثبت زمان پرداخت +03:00، تشخیص نوع مشتری و هشدار اصلاح ادز)
    document.querySelectorAll('.status-select').forEach(select => {
        select.addEventListener('change', async (e) => {
            const newStatus = e.target.value;
            const docId = e.target.dataset.id;
            const colName = e.target.dataset.col;
            const invIndex = allInvoices.findIndex(i => i.id === docId && i.collectionName === colName);
            const currentInv = invIndex > -1 ? allInvoices[invIndex] : null;
            const prevStatus = currentInv ? currentInv.status : '';

            if(newStatus === 'نهایی') e.target.classList.add('status-نهایی');
            else e.target.classList.remove('status-نهایی');

            try {
                const updatePayload = { status: newStatus };

                if (newStatus === 'نهایی') {
                    if (prevStatus !== 'نهایی') {
                        updatePayload.finalizedAt = serverTimestamp();
                    }
                    // ثبت زمان پرداخت به وقت ترکیه (+03:00) فقط اگر قبلاً پرداخت نشده یا لغو شده بود
                    if (prevStatus !== 'نهایی' || !currentInv?.paid_at) {
                        const nowMs = Date.now();
                        updatePayload.paid_at = formatTurkeyDateTime(nowMs);
                        updatePayload.paid_at_ms = nowMs;
                    }
                    // تشخیص خودکار خرید اول/تکراری در صورت عدم تعیین دستی قبلی
                    if (currentInv && !currentInv.customer_order_type) {
                        updatePayload.customer_order_type = detectCustomerOrderType(currentInv, allInvoices);
                    }
                    if (currentInv && !currentInv.gads_export_status) {
                        updatePayload.gads_export_status = "not_exported";
                    }
                } else {
                    // اگر پرداخت لغو یا برگردانده شد، paid_at پاک شود تا در تایید مجدد زمان جدید ثبت شود
                    if (prevStatus === 'نهایی') {
                        updatePayload.paid_at = null;
                        updatePayload.paid_at_ms = null;
                    }
                    // اگر قبلاً به گوگل ادز گزارش شده بود و الان کنسل/برگشت خورد => نیازمند اصلاح
                    if (currentInv && currentInv.gads_export_status === 'exported') {
                        updatePayload.gads_export_status = "needs_adjustment";
                    }
                }

                await updateDoc(doc(db, colName, docId), updatePayload);
                if(invIndex > -1) {
                    allInvoices[invIndex].status = newStatus;
                    if (newStatus === 'نهایی') {
                        if (prevStatus !== 'نهایی') {
                            allInvoices[invIndex].finalizedAt = { toMillis: () => Date.now(), toDate: () => new Date() };
                        }
                        if (updatePayload.paid_at) {
                            allInvoices[invIndex].paid_at = updatePayload.paid_at;
                            allInvoices[invIndex].paid_at_ms = updatePayload.paid_at_ms;
                        }
                        if (updatePayload.customer_order_type) {
                            allInvoices[invIndex].customer_order_type = updatePayload.customer_order_type;
                        }
                        if (updatePayload.gads_export_status) {
                            allInvoices[invIndex].gads_export_status = updatePayload.gads_export_status;
                        }
                    } else {
                        if (prevStatus === 'نهایی') {
                            allInvoices[invIndex].paid_at = null;
                            allInvoices[invIndex].paid_at_ms = null;
                        }
                        if (updatePayload.gads_export_status) {
                            allInvoices[invIndex].gads_export_status = updatePayload.gads_export_status;
                        }
                    }
                }
                applyFilters();
            } catch (error) { alert("خطا در تغییر وضعیت"); }
        });
    });

    // رویداد تغییر دستی نوع سفارش مشتری (خرید اول / خرید تکراری)
    document.querySelectorAll('.order-type-select').forEach(select => {
        select.addEventListener('change', async (e) => {
            const newOrderType = e.target.value;
            const docId = e.target.dataset.id;
            const colName = e.target.dataset.col;
            try {
                e.target.disabled = true;
                await updateDoc(doc(db, colName, docId), { customer_order_type: newOrderType });
                const invIndex = allInvoices.findIndex(i => i.id === docId && i.collectionName === colName);
                if (invIndex > -1) allInvoices[invIndex].customer_order_type = newOrderType;
                e.target.disabled = false;
            } catch (error) {
                alert("خطا در ثبت نوع خرید مشتری");
                e.target.disabled = false;
            }
        });
    });

    // رویداد تغییر منبع مشتری (Lead Source)
    document.querySelectorAll('.source-select').forEach(select => {
        select.addEventListener('change', async (e) => {
            let newValue = e.target.value;
            const docId = e.target.dataset.id;
            const colName = e.target.dataset.col;

            if (newValue === 'add_new') {
                const customSource = prompt("لطفاً نام منبع جدید را وارد کنید (مثلاً: فیسبوک):");
                if (customSource && customSource.trim() !== '') {
                    newValue = customSource.trim();
                } else {
                    // اگر منصرف شد، برگردد به مقدار قبلی
                    const inv = allInvoices.find(i => i.id === docId && i.collectionName === colName);
                    e.target.value = inv.leadSource || '';
                    return;
                }
            }

            try {
                e.target.disabled = true; // قفل موقت تا ذخیره در دیتابیس انجام شود
                await updateDoc(doc(db, colName, docId), { leadSource: newValue });
                
                // آپدیت حافظه موقت سیستم
                const invIndex = allInvoices.findIndex(i => i.id === docId && i.collectionName === colName);
                if(invIndex > -1) allInvoices[invIndex].leadSource = newValue;
                
                e.target.disabled = false;
                applyFilters(); // رفرش جدول تا منبع جدید در لیست همه کشویی‌ها ظاهر شود
                
            } catch (error) { 
                alert("خطا در ثبت منبع"); 
                e.target.disabled = false;
            }
        });
    });

    document.querySelectorAll('.del-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            if (confirm("حذف فاکتور؟")) {
                await deleteDoc(doc(db, e.target.dataset.col, e.target.dataset.id));
                loadInvoices();
            }
        });
    });
}

function applyFilters() {
    const searchTerm = searchInput.value.toLowerCase();
    const selectedType = filterType.value;

    const filteredData = allInvoices.filter(inv => {
        const matchName = (inv.customerName || "").toLowerCase().includes(searchTerm);
        const matchPhone = (inv.customerPhone || "").includes(searchTerm);
        const matchInvNo = (inv.invoiceNumber || "").toLowerCase().includes(searchTerm);
        const matchOrderId = (inv.order_id || "").toLowerCase().includes(searchTerm);
        const matchSeller = (inv.salespersonName || "").toLowerCase().includes(searchTerm);
        const matchSearch = matchName || matchPhone || matchInvNo || matchOrderId || matchSeller;
        const matchType = selectedType === "all" || (selectedType === "website" ? inv.fromWebsite === true : inv.invoiceType === selectedType);
        return matchSearch && matchType;
    });
    renderTable(filteredData);
}

searchInput.addEventListener('input', applyFilters);
filterType.addEventListener('change', applyFilters);
