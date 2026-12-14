import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApp } from '@/context/AppContext';
import { BUILTIN_SECTORS, parseCustomSectorProfile } from '@/services/sectors';
import type { SectorTypeId, SectorProfile } from '@/types';
import { Store, Check, Upload, Layers } from 'lucide-react';
import { ModalShell } from '@/components/ui/ModalShell';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/StatusBadge';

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
    <ModalShell
      open
      onClose={onClose}
      size="2xl"
      title={isRTL ? 'تهيئة قطاع النشاط التجاري (Vertical Templates)' : 'Business Sector Profile (Vertical Templates)'}
      subtitle={isRTL ? 'تخصيص الحقول والتنبيهات تلقائيًا حسب نوع نشاطك التجاري' : 'Automatically customize fields and alerts for your industry'}
      icon={<Store className="w-5 h-5 text-primary" />}
      headerActions={
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowJsonTab(!showJsonTab)}
          className="gap-1.5 text-xs"
        >
          <Upload className="w-3.5 h-3.5" />
          <span>{showJsonTab ? (isRTL ? 'القطاعات المدمجة' : 'Built-in Sectors') : (isRTL ? 'استيراد قطاع JSON' : 'Import JSON Sector')}</span>
        </Button>
      }
      footer={
        !showJsonTab ? (
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              onClick={() => {
                const chosen = BUILTIN_SECTORS[selectedId] || BUILTIN_SECTORS.general;
                handleSelectSector(chosen);
              }}
              className="gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>{isRTL ? 'تطبيق وتفعيل البروفايل' : 'Apply & Activate Profile'}</span>
            </Button>
          </div>
        ) : undefined
      }
    >
      <div>
        {!showJsonTab ? (
          <div className="space-y-3">
            {!isBuiltinCurrent && (
              <div className="rounded-xl border border-primary/30 bg-primary/10 p-3 text-xs flex items-center justify-between gap-2">
                <span>
                  {isRTL
                    ? `القطاع النشط حاليًا: ${currentProfile.nameAr} (مخصص JSON)`
                    : `Currently active custom profile: ${currentProfile.name || currentProfile.nameAr}`}
                </span>
                <StatusBadge tone="success" label={isRTL ? 'نشط حاليًا' : 'Active'} />
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
              {Object.values(BUILTIN_SECTORS).map(sec => {
                const isCurrent = currentProfile.id === sec.id;
                const isSelected = selectedId === sec.id;
                return (
                  <div
                    key={sec.id}
                    onClick={() => setSelectedId(sec.id)}
                    className={`p-4 rounded-xl border-2 transition cursor-pointer flex flex-col justify-between space-y-2 ${
                      isSelected
                        ? 'border-primary bg-primary/10'
                        : 'border-border bg-surface-container-low hover:border-primary/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-bold flex items-center gap-2 text-foreground">
                        <Layers className="w-4 h-4 text-primary shrink-0" />
                        <span>{isRTL ? sec.nameAr : sec.name}</span>
                      </div>
                      {isCurrent && (
                        <StatusBadge tone="pending" label={isRTL ? 'نشط حاليًا' : 'Active'} />
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">{isRTL ? sec.descriptionAr : sec.name}</p>
                    <div className="flex flex-wrap gap-1 pt-2 border-t border-border/70 text-[11px] text-muted-foreground">
                      {sec.showColorSize && <span className="bg-card px-1.5 py-0.5 border border-border rounded">{isRTL ? 'مقاسات وألوان' : 'Sizes & Colors'}</span>}
                      {sec.showWeightScaleBarcode && <span className="bg-card px-1.5 py-0.5 border border-border rounded">{isRTL ? 'باركود ميزان' : 'Scale Barcode'}</span>}
                      {sec.showSerialTracking && <span className="bg-card px-1.5 py-0.5 border border-border rounded">{isRTL ? 'سيريال أجهزة' : 'Serial Tracking'}</span>}
                      {sec.showExpiryDate && <span className="bg-card px-1.5 py-0.5 border border-border rounded">{isRTL ? 'صلاحية الأصناف' : 'Expiry Dates'}</span>}
                      {sec.showMaintenanceModule && <span className="bg-card px-1.5 py-0.5 border border-border rounded">{isRTL ? 'ورش وصيانة' : 'Maintenance'}</span>}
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
              className="w-full font-mono text-xs border border-border rounded-xl p-3 bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
            <Button type="button" onClick={handleImportJson} className="w-full">
              {isRTL ? 'تحميل وتفعيل القطاع المخصص' : 'Load & Activate Custom Profile'}
            </Button>
          </div>
        )}
      </div>
    </ModalShell>
  );
}
