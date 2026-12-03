import type { AIResponse } from '@/types/ai';
import type { AppState } from '@/types';

/**
 * Parses queries locally using regex rules when offline or when cloud AI is unavailable.
 */
export function parseLocally(text: string, _state: AppState): AIResponse | null {
  const query = text.trim().toLowerCase();

  // 1. REPORT GENERATION
  const reportTriggers = ['تقرير', 'انشئ تقرير', 'أنشئ تقرير', 'اعمل تقرير', 'استخرج تقرير', 'تصدير تقرير', 'report', 'export report'];
  if (reportTriggers.some((kw) => query.includes(kw))) {
    let reportType: 'sales' | 'purchases' | 'inventory' | 'customer_debts' | 'profit_summary' = 'sales';
    let labelAr = 'المبيعات';
    let labelEn = 'Sales';
    if (query.includes('مخزون') || query.includes('مخزن') || query.includes('اصناف') || query.includes('أصناف') || query.includes('inventory')) {
      reportType = 'inventory';
      labelAr = 'المخزون';
      labelEn = 'Inventory';
    } else if (query.includes('مشتريات') || query.includes('شراء') || query.includes('مورد') || query.includes('purchase')) {
      reportType = 'purchases';
      labelAr = 'المشتريات';
      labelEn = 'Purchases';
    } else if (query.includes('ديون') || query.includes('مديونية') || query.includes('عملاء') || query.includes('debt')) {
      reportType = 'customer_debts';
      labelAr = 'مديونيات العملاء';
      labelEn = 'Customer Debts';
    } else if (query.includes('ربح') || query.includes('ارباح') || query.includes('أرباح') || query.includes('profit')) {
      reportType = 'profit_summary';
      labelAr = 'الأرباح والخسائر';
      labelEn = 'Profit Summary';
    }

    return {
      type: 'action',
      message: `Generating ${labelEn} report`,
      messageAr: `توليد تقرير ${labelAr} وتصديره إلى Excel`,
      action: {
        type: 'GENERATE_REPORT',
        data: { reportType, exportExcel: true },
        message: `Generate ${labelEn} report`,
        messageAr: `إنشاء تقرير ${labelAr}`,
      },
    };
  }

  // 2. NAVIGATION
  const navModules = [
    { keywords: ['مخزن', 'مخازن', 'اصناف', 'أصناف', 'بضاعة', 'منتجات', 'inventory', 'item', 'stock'], module: 'inventory', nameAr: 'المخزون والمنتجات', nameEn: 'Inventory' },
    { keywords: ['مبيعات', 'بيع', 'فاتورة مبيعات', 'كاشير', 'نقاط البيع', 'pos', 'sale', 'invoice'], module: 'sales', nameAr: 'المبيعات ونقاط البيع', nameEn: 'Sales & POS' },
    { keywords: ['مشتريات', 'شراء', 'فاتورة مشتريات', 'موردين', 'purchase'], module: 'purchases', nameAr: 'المشتريات', nameEn: 'Purchases' },
    { keywords: ['خزنة', 'خزينة', 'حسابات', 'سند', 'صرف', 'قبض', 'مالي', 'معاملة', 'treasury', 'safe', 'transaction'], module: 'treasury', nameAr: 'الخزينة والحسابات', nameEn: 'Treasury' },
    { keywords: ['تقارير', 'احصائيات', 'إحصائيات', 'لوحة التحكم', 'dashboard', 'analytics'], module: 'reports', nameAr: 'التقارير ولوحة التحكم', nameEn: 'Reports & Dashboard' },
    { keywords: ['موظف', 'موظفين', 'رواتب', 'شؤون موظفين', 'hr', 'payroll', 'employee'], module: 'hr', nameAr: 'الموارد البشرية والرواتب', nameEn: 'HR & Payroll' },
    { keywords: ['دعم', 'مساعدة فنية', 'support'], module: 'support', nameAr: 'الدعم الفني', nameEn: 'Support' },
    { keywords: ['اعدادات', 'إعدادات', 'ضبط', 'setting'], module: 'settings', nameAr: 'الإعدادات', nameEn: 'Settings' },
  ];

  const hasNavKeyword = ['اذهب', 'افتح', 'شاش', 'صفح', 'انتقل', 'عرض', 'وريني', 'go', 'open', 'navigate', 'show', 'view'].some((kw) => query.includes(kw));
  if (hasNavKeyword) {
    for (const m of navModules) {
      if (m.keywords.some((kw) => query.includes(kw))) {
        return {
          type: 'action',
          message: `Navigating to ${m.nameEn} module`,
          messageAr: `جارٍ الانتقال إلى شاشة ${m.nameAr}`,
          action: {
            type: 'NAVIGATE',
            data: { module: m.module },
            message: `Navigate to ${m.nameEn}`,
            messageAr: `الانتقال إلى ${m.nameAr}`,
          },
        };
      }
    }
  }

  // 3. ADD ITEM
  const addItemKeywords = [
    'اضف صنف', 'أضف صنف', 'ضيف صنف', 'اضافة صنف', 'إضافة صنف',
    'سجل صنف', 'جديد صنف', 'منتج جديد', 'اضف منتج', 'أضف منتج',
    'اضافة منتج', 'إضافة منتج', 'add item', 'add product', 'new item',
  ];
  if (addItemKeywords.some((kw) => query.includes(kw))) {
    let clean = text;
    for (const kw of addItemKeywords) {
      const idx = clean.toLowerCase().indexOf(kw);
      if (idx !== -1) {
        clean = clean.substring(idx + kw.length);
        break;
      }
    }
    clean = clean.trim();

    let salePrice = 0;
    let purchasePrice = 0;

    const saleMatch = clean.match(/(?:سعر بيع|سعر البيع|بيع|سعر|بيع بسعر|سعر المبيع|sale|price)\s*(\d+(?:\.\d+)?)/i) || clean.match(/(?:بسعر|at)\s*(\d+(?:\.\d+)?)/i);
    const purchaseMatch = clean.match(/(?:سعر شراء|سعر الشراء|شراء|شراء بسعر|purchase|buy)\s*(\d+(?:\.\d+)?)/i);

    if (saleMatch) {
      salePrice = parseFloat(saleMatch[1]);
    }
    if (purchaseMatch) {
      purchasePrice = parseFloat(purchaseMatch[1]);
    } else if (salePrice > 0) {
      purchasePrice = Math.round(salePrice * 0.7 * 100) / 100;
    }

    const barcodeMatch = clean.match(/(?:باركود|رقم باركود|كود|barcode|code)\s*(\w+)/i);
    const barcode = barcodeMatch ? barcodeMatch[1] : '';

    const quantityMatch = clean.match(/(?:كمية|عدد|مخزون|كميه|quantity|stock|qty)\s*(\d+)/i);
    const quantity = quantityMatch ? parseInt(quantityMatch[1], 10) : 0;

    let name = clean
      .replace(/(?:سعر بيع|سعر البيع|بيع|سعر المبيع|سعر|بيع بسعر|price|sale price)\s*\d+(?:\.\d+)?/gi, '')
      .replace(/(?:بسعر|at)\s*\d+(?:\.\d+)?/gi, '')
      .replace(/(?:سعر شراء|سعر الشراء|شراء|شراء بسعر|purchase|buy)\s*\d+(?:\.\d+)?/gi, '')
      .replace(/(?:باركود|رقم باركود|كود|barcode|code)\s*\w+/gi, '')
      .replace(/(?:كمية|عدد|مخزون|كميه|quantity|stock|qty)\s*\d+/gi, '')
      .replace(/[،,.]/g, '')
      .trim();

    if (!name) {
      name = 'صنف غير مسمى';
    }

    return {
      type: 'action',
      message: `Adding new item: ${name} (Price: ${salePrice})`,
      messageAr: `إضافة صنف جديد: ${name} (بسعر: ${salePrice})`,
      action: {
        type: 'ADD_ITEM',
        data: {
          name,
          nameAr: name,
          salePrice,
          purchasePrice,
          wholesalePrice: Math.round(salePrice * 0.9 * 100) / 100,
          stockQuantity: quantity,
          barcode: barcode || `AI-${Date.now()}`,
        },
        message: `Add new product ${name}`,
        messageAr: `إضافة الصنف الجديد ${name}`,
      },
    };
  }

  // 4. ADD CUSTOMER
  const addCustomerKeywords = ['اضف عميل', 'أضف عميل', 'اضافة عميل', 'إضافة عميل', 'سجل عميل', 'عميل جديد', 'تنزيل عميل', 'add customer', 'new customer'];
  if (addCustomerKeywords.some((kw) => query.includes(kw))) {
    let clean = text;
    for (const kw of addCustomerKeywords) {
      const idx = clean.toLowerCase().indexOf(kw);
      if (idx !== -1) {
        clean = clean.substring(idx + kw.length);
        break;
      }
    }
    clean = clean.trim();

    const phoneMatch = clean.match(/(?:تليفون|تلفون|رقم|موبايل|هاتف|هاتف رقم|phone|mobile|tel)\s*(\d+)/i) || clean.match(/(\d{7,15})/);
    const phone = phoneMatch ? phoneMatch[1] : '';

    let name = clean
      .replace(/(?:تليفون|تلفون|رقم|موبايل|هاتف|هاتف رقم|phone|mobile|tel)\s*\d+/gi, '')
      .replace(/(\d{7,15})/g, '')
      .replace(/(?:اسمه|اسم|name)\s*/gi, '')
      .replace(/[،,.]/g, '')
      .trim();

    if (!name) name = 'عميل جديد';

    return {
      type: 'action',
      message: `Adding customer: ${name} (Phone: ${phone})`,
      messageAr: `إضافة عميل جديد: ${name} (هاتف: ${phone})`,
      action: {
        type: 'ADD_CUSTOMER',
        data: { name, nameAr: name, phone, email: '', address: '' },
        message: `Add customer ${name}`,
        messageAr: `إضافة العميل ${name}`,
      },
    };
  }

  // 5. ADD SUPPLIER
  const addSupplierKeywords = ['اضف مورد', 'أضف مورد', 'اضافة مورد', 'إضافة مورد', 'سجل مورد', 'مورد جديد', 'تنزيل مورد', 'add supplier', 'new supplier'];
  if (addSupplierKeywords.some((kw) => query.includes(kw))) {
    let clean = text;
    for (const kw of addSupplierKeywords) {
      const idx = clean.toLowerCase().indexOf(kw);
      if (idx !== -1) {
        clean = clean.substring(idx + kw.length);
        break;
      }
    }
    clean = clean.trim();

    const phoneMatch = clean.match(/(?:تليفون|تلفون|رقم|موبايل|هاتف|هاتف رقم|phone|mobile|tel)\s*(\d+)/i) || clean.match(/(\d{7,15})/);
    const phone = phoneMatch ? phoneMatch[1] : '';

    let name = clean
      .replace(/(?:تليفون|تلفون|رقم|موبايل|هاتف|هاتف رقم|phone|mobile|tel)\s*\d+/gi, '')
      .replace(/(\d{7,15})/g, '')
      .replace(/(?:اسمه|اسم|name)\s*/gi, '')
      .replace(/[،,.]/g, '')
      .trim();

    if (!name) name = 'مورد جديد';

    return {
      type: 'action',
      message: `Adding supplier: ${name} (Phone: ${phone})`,
      messageAr: `إضافة مورد جديد: ${name} (هاتف: ${phone})`,
      action: {
        type: 'ADD_SUPPLIER',
        data: { name, nameAr: name, phone, email: '', address: '' },
        message: `Add supplier ${name}`,
        messageAr: `إضافة المورد ${name}`,
      },
    };
  }

  // 6. ADD TRANSACTION (TREASURY)
  const addTxKeywords = ['اضف مصروف', 'أضف مصروف', 'سجل مصروف', 'مصروف جديد', 'مصاريف', 'اضف ايراد', 'سجل ايراد', 'ايراد جديد', 'اضافة معاملة', 'add transaction', 'add expense', 'add income'];
  if (addTxKeywords.some((kw) => query.includes(kw))) {
    const isExpense = query.includes('مصروف') || query.includes('مصاريف') || query.includes('expense');

    const amountMatch = text.match(/(\d+(?:\.\d+)?)/);
    const amount = amountMatch ? parseFloat(amountMatch[1]) : 0;

    let desc = text
      .replace(/(?:اضف مصروف|أضف مصروف|سجل مصروف|مصروف جديد|مصاريف|اضف ايراد|سجل ايراد|ايراد جديد|اضافة معاملة|add transaction|add expense|add income)/gi, '')
      .replace(/\d+(?:\.\d+)?/g, '')
      .replace(/(?:جنيه|ريال|دولار|egp|usd|sar)/gi, '')
      .replace(/[،,.]/g, '')
      .trim();

    if (!desc) desc = isExpense ? 'مصروفات عامة' : 'إيرادات عامة';

    return {
      type: 'action',
      message: `Adding ${isExpense ? 'expense' : 'income'} of ${amount}: ${desc}`,
      messageAr: `إضافة ${isExpense ? 'مصروف' : 'إيراد'} بقيمة ${amount}: ${desc}`,
      action: {
        type: 'ADD_TRANSACTION',
        data: {
          type: isExpense ? 'expense' : 'income',
          amount,
          description: desc,
          category: isExpense ? 'Utilities' : 'Sales',
        },
        message: `Add ${isExpense ? 'expense' : 'income'} of ${amount} for ${desc}`,
        messageAr: `إضافة ${isExpense ? 'مصروف' : 'إيراد'} بقيمة ${amount} لـ ${desc}`,
      },
    };
  }

  // 7. ADD EMPLOYEE
  const addEmpKeywords = ['اضف موظف', 'أضف موظف', 'اضافة موظف', 'سجل موظف', 'موظف جديد', 'add employee', 'new employee'];
  if (addEmpKeywords.some((kw) => query.includes(kw))) {
    let clean = text;
    for (const kw of addEmpKeywords) {
      const idx = clean.toLowerCase().indexOf(kw);
      if (idx !== -1) {
        clean = clean.substring(idx + kw.length);
        break;
      }
    }
    clean = clean.trim();

    const salaryMatch = clean.match(/(?:راتب|براتب|مرتب|salary)\s*(\d+)/i);
    const salary = salaryMatch ? parseFloat(salaryMatch[1]) : 0;

    const phoneMatch = clean.match(/(?:تليفون|تلفون|رقم|phone)\s*(\d+)/i);
    const phone = phoneMatch ? phoneMatch[1] : '';

    let jobTitle = '';
    const jobKeywords = ['محاسب', 'كاشير', 'مدير', 'بائع', 'حارس', 'عامل', 'سائق', 'موظف', 'accountant', 'cashier', 'manager', 'salesman'];
    for (const jk of jobKeywords) {
      if (clean.includes(jk)) {
        jobTitle = jk;
        break;
      }
    }

    let name = clean
      .replace(/(?:راتب|براتب|مرتب|salary)\s*\d+/gi, '')
      .replace(/(?:تليفون|تلفون|رقم|phone)\s*\d+/gi, '')
      .replace(new RegExp(jobTitle, 'gi'), '')
      .replace(/(?:اسمه|اسم|name)\s*/gi, '')
      .replace(/[،,.]/g, '')
      .trim();

    if (!name) name = 'موظف جديد';

    return {
      type: 'action',
      message: `Adding employee: ${name} (Salary: ${salary})`,
      messageAr: `إضافة موظف جديد: ${name} (براتب: ${salary})`,
      action: {
        type: 'ADD_EMPLOYEE',
        data: { name, nameAr: name, phone, salary, jobTitle, department: jobTitle ? 'Administration' : '' },
        message: `Add employee ${name}`,
        messageAr: `إضافة الموظف ${name}`,
      },
    };
  }

  return null;
}

/**
 * Provides responses for general queries related to current AppState when offline.
 */
export function handleOfflineQuery(query: string, state: AppState): AIResponse {
  const q = query.toLowerCase();
  const items = state.items || [];
  const customers = state.customers || [];
  const suppliers = state.suppliers || [];
  const salesInvoices = state.salesInvoices || [];
  const purchaseInvoices = state.purchaseInvoices || [];

  const totalItems = items.length;
  const lowStock = items.filter((i) => i.stockQuantity > 0 && i.stockQuantity <= i.minStockLevel).length;
  const outOfStock = items.filter((i) => i.stockQuantity === 0).length;
  const totalCustomers = customers.length;
  const totalSuppliers = suppliers.length;
  const totalSales = salesInvoices.reduce((sum, inv) => sum + inv.total, 0);
  const totalPurchases = purchaseInvoices.reduce((sum, inv) => sum + inv.total, 0);

  const totalCostOfGoodsSold = salesInvoices.reduce((sum, inv) => {
    return sum + inv.items.reduce((itemSum, saleItem) => {
      const item = items.find((i) => i.id === saleItem.itemId);
      const cost = item ? item.purchasePrice * saleItem.quantity : 0;
      return itemSum + cost;
    }, 0);
  }, 0);

  const totalExpenses = (state.transactions || [])
    .filter((t) => t.type === 'expense')
    .reduce((sum, t) => sum + t.amount, 0);

  const totalProfit = totalSales - totalCostOfGoodsSold - totalExpenses;
  const totalCustomerDebt = customers.reduce((sum, c) => sum + c.balance, 0);
  const totalSupplierDebt = suppliers.reduce((sum, s) => sum + s.balance, 0);

  if (q.includes('مبيعات') || q.includes('بيع') || q.includes('sales')) {
    return {
      type: 'question',
      message: `Total sales is ${totalSales.toLocaleString()} across ${salesInvoices.length} invoices.`,
      messageAr: `إجمالي المبيعات في Fatora هو ${totalSales.toLocaleString()} عبر ${salesInvoices.length} فاتورة مبيعات.`,
    };
  }

  if (q.includes('مشتريات') || q.includes('شراء') || q.includes('purchases')) {
    return {
      type: 'question',
      message: `Total purchases is ${totalPurchases.toLocaleString()} across ${purchaseInvoices.length} invoices.`,
      messageAr: `إجمالي المشتريات هو ${totalPurchases.toLocaleString()} عبر ${purchaseInvoices.length} فاتورة مشتريات.`,
    };
  }

  if (q.includes('ارباح') || q.includes('أرباح') || q.includes('ربح') || q.includes('profit')) {
    return {
      type: 'question',
      message: `Total net profit is ${totalProfit.toLocaleString()} (Sales: ${totalSales.toLocaleString()}, Purchases: ${totalPurchases.toLocaleString()}).`,
      messageAr: `إجمالي صافي الأرباح هو ${totalProfit.toLocaleString()} (المبيعات: ${totalSales.toLocaleString()}، المشتريات: ${totalPurchases.toLocaleString()}).`,
    };
  }

  if (q.includes('مخزن') || q.includes('مخزون') || q.includes('اصناف') || q.includes('أصناف') || q.includes('منتجات') || q.includes('inventory') || q.includes('stock')) {
    return {
      type: 'question',
      message: `Inventory status: ${totalItems} total items, ${lowStock} low stock, ${outOfStock} out of stock.`,
      messageAr: `حالة المخزن: إجمالي الأصناف ${totalItems} صنف، منها ${lowStock} منخفض المخزون، و ${outOfStock} نفذت تماماً.`,
    };
  }

  if (q.includes('ديون') || q.includes('مديونية') || q.includes('مستحقات') || q.includes('debt')) {
    return {
      type: 'question',
      message: `Outstanding debts: Customers owe you ${totalCustomerDebt.toLocaleString()}. You owe suppliers ${totalSupplierDebt.toLocaleString()}.`,
      messageAr: `المديونيات المستحقة: العملاء يدينون لك بـ ${totalCustomerDebt.toLocaleString()}. وأنت تدين للموردين بـ ${totalSupplierDebt.toLocaleString()}.`,
    };
  }

  if (q.includes('عميل') || q.includes('عملاء') || q.includes('customers')) {
    return {
      type: 'question',
      message: `You have ${totalCustomers} customers registered. Total customer balance is ${totalCustomerDebt.toLocaleString()}.`,
      messageAr: `لديك ${totalCustomers} عميل مسجل. إجمالي مستحقاتك لدى العملاء هو ${totalCustomerDebt.toLocaleString()}.`,
    };
  }

  if (q.includes('مورد') || q.includes('موردين') || q.includes('suppliers')) {
    return {
      type: 'question',
      message: `You have ${totalSuppliers} suppliers registered. Total supplier debt is ${totalSupplierDebt.toLocaleString()}.`,
      messageAr: `لديك ${totalSuppliers} مورد مسجل. إجمالي ديونك للموردين هو ${totalSupplierDebt.toLocaleString()}.`,
    };
  }

  return {
    type: 'question',
    message: `[Local Mode] Could not reach cloud AI right now. You can still ask about Fatora sales, inventory, profits, debts, or request adding items, customers, or generating reports.`,
    messageAr: `[وضع العمل المحلي]: تعذر الاتصال بخدمة الذكاء الاصطناعي السحابية حاليًا. يمكنك سؤالي محليًا عن إحصائيات المخزن، المبيعات، الأرباح، الديون، أو طلب إضافة أصناف/عملاء أو إنشاء تقرير.`,
  };
}
