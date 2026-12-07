import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FocusTrap } from '@/components/ui/FocusTrap';
import { useApp } from '@/context/AppContext';
import { BUILTIN_SECTORS, parseCustomSectorProfile } from '@/services/sectors';
import type { SectorTypeId, SectorProfile } from '@/types';
import { Store, Check, Upload, Layers } from 'lucide-react';

export function SectorProfileModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { state, dispatch, showToast } = useApp();
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const currentProfile = state.data.sectorProfile || BUILTIN_SECTORS.general;

  const isBuiltinCurrent = Boolean(BUILTIN_SECTORS[currentProfile.id]);
  const [selectedId, setSelectedId] = useState<SectorTypeId>(
    isBuiltinCurrent ? currentProfile.id : 'general',
  );
  const [jsonInput, setJsonInput] = useState('');
  const [showJsonTab, setShowJsonTab] = useState(false);

  if (!isOpen) return null;

  const handleSelectSector = (profile: SectorProfile) => {
    dispatch({ type: 'SET_SECTOR_PROFILE', payload: profile });
    showToast(
      isRTL ? `تمت تهيئة النظام على بروفايل: ${profile.nameAr}` : `System configured with sector profile: ${profile.name || profile.nameAr}`,
      'success',
    );
    onClose();
  };

  const handleImportJson = () => {
    const parsed = parseCustomSectorProfile(jsonInput);
    if (!parsed) {
      showToast(isRTL ? 'ملف JSON غير صالح أو يفتقد للحقول المطلوبة' : 'Invalid JSON or missing required fields', 'error');
      return;
    }
    handleSelectSector(parsed);
  };

  return (
    <FocusTrap>
    <div role="dialog" aria-modal="true" className={`fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4 ${isRTL ? 'dir-rtl text-right' : 'dir-ltr text-left'}`}>
      <div className="bg-card text-foreground border border-border rounded-2xl max-w-2xl w-full p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 rounded-xl">
              <Store className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-lg font-bold">{isRTL ? 'تهيئة قطاع النشاط التجاري (Vertical Templates)' : 'Business Sector Profile (Vertical Templates)'}</h3>
              <p className="text-xs text-muted-foreground">{isRTL ? 'تخصيص الحقول والتنبيهات تلقائيًا حسب نوع نشاطك التجاري' : 'Automatically customize fields and alerts for your industry'}</p>
            </div>
          </div>
          <button
            onClick={() => setShowJsonTab(!showJsonTab)}
            className="text-xs bg-muted text-foreground px-3 py-1.5 rounded-lg font-medium hover:bg-accent flex items-center gap-1"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{showJsonTab ? (isRTL ? 'القطاعات المدمجة' : 'Built-in Sectors') : (isRTL ? 'استيراد قطاع JSON' : 'Import JSON Sector')}</span>
          </button>
        </div>

        {!showJsonTab ? (
          <div className="space-y-3">
            {!isBuiltinCurrent && (
              <div className="rounded-xl border border-indigo-300 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/30 p-3 text-xs flex items-center justify-between gap-2">
                <span>
                  {isRTL
                    ? `القطاع النشط حاليًا: ${currentProfile.nameAr} (مخصص JSON)`
                    : `Currently active custom profile: ${currentProfile.name || currentProfile.nameAr}`}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-bold">
                  {isRTL ? 'نشط حاليًا' : 'Active'}
                </span>
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
            {Object.values(BUILTIN_SECTORS).map(sec => {
              const isCurrent = currentProfile.id === sec.id;
              return (
                <div
                  key={sec.id}
                  onClick={() => setSelectedId(sec.id)}
                  className={`p-4 rounded-xl border-2 transition cursor-pointer flex flex-col justify-between space-y-2 ${
                    selectedId === sec.id
                      ? 'border-indigo-600 bg-indigo-50/50 dark:bg-indigo-950/30'
                      : 'border-border bg-muted/30 hover:border-muted-foreground/30'
                  }`}
                >
                  <div className="flex items-start justify-between">
                    <div className="font-bold flex items-center gap-2">
                      <Layers className="w-4 h-4 text-indigo-600" />
                      <span>{isRTL ? sec.nameAr : sec.name}</span>
                    </div>
                    {isCurrent && (
                      <span className="text-[10px] bg-indigo-600 text-white px-2 py-0.5 rounded-full font-bold">
                        {isRTL ? 'نشط حاليًا' : 'Active'}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">{isRTL ? sec.descriptionAr : sec.name}</p>
                  <div className="flex flex-wrap gap-1 pt-2 border-t border-border text-[11px] text-muted-foreground">
                    {sec.showColorSize && <span className="bg-background px-1.5 py-0.5 border border-border rounded">{isRTL ? 'مقاسات وألوان' : 'Sizes & Colors'}</span>}
                    {sec.showWeightScaleBarcode && <span className="bg-background px-1.5 py-0.5 border border-border rounded">{isRTL ? 'باركود ميزان' : 'Scale Barcode'}</span>}
                    {sec.showSerialTracking && <span className="bg-background px-1.5 py-0.5 border border-border rounded">{isRTL ? 'سيريال أجهزة' : 'Serial Tracking'}</span>}
                    {sec.showExpiryDate && <span className="bg-background px-1.5 py-0.5 border border-border rounded">{isRTL ? 'صلاحية الأصناف' : 'Expiry Dates'}</span>}
                    {sec.showMaintenanceModule && <span className="bg-background px-1.5 py-0.5 border border-border rounded">{isRTL ? 'ورش وصيانة' : 'Maintenance'}</span>}
                  </div>
                </div>
              );
            })}
            </div>
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <p className="text-xs text-muted-foreground">
              {isRTL
                ? 'يمكنك استيراد بروفايل قطاع مخصص عبر لصق كائن JSON الذي يحتوي على الإعدادات المطلوبة:'
                : 'Paste a custom sector profile JSON object containing the desired configuration:'}
            </p>
            <textarea
              rows={6}
              placeholder='{"id":"custom_store","nameAr":"قطاع مخصص","showColorSize":true}'
              value={jsonInput}
              onChange={e => setJsonInput(e.target.value)}
              dir="ltr"
              className="w-full font-mono text-xs border border-border rounded-xl p-3 bg-background"
            />
            <button
              onClick={handleImportJson}
              className="w-full py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold"
            >
              {isRTL ? 'تحميل وتفعيل القطاع المخصص' : 'Load & Activate Custom Profile'}
            </button>
          </div>
        )}

        {!showJsonTab && (
          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <button onClick={onClose} className="px-4 py-2 text-muted-foreground bg-muted rounded-xl text-sm hover:bg-accent">
              {t('common.cancel')}
            </button>
            <button
              onClick={() => {
                const chosen = BUILTIN_SECTORS[selectedId] || BUILTIN_SECTORS.general;
                handleSelectSector(chosen);
              }}
              className="px-5 py-2 text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl text-sm font-bold flex items-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>{isRTL ? 'تطبيق وتفعيل البروفايل' : 'Apply & Activate Profile'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
    </FocusTrap>
  );
}
