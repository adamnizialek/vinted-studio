import { useEffect, useState } from 'react'
import { putEntity } from '@/db/db'
import type { Sale, SaleStatus } from '@/db/types'
import { toast } from '@/state/toast'
import { SALE_STATUS_LABELS } from '@/lib/constants'
import { accountLabel } from '@/lib/accounts'
import { dateFromInput, dateInputValue } from '@/lib/format'
import { restockOnRefund, shouldRestockOnSave } from '@/lib/productActions'
import { saleExtras } from '@/lib/extraFields'
import { Button, Field, Modal, MoreFields, NumberInput, Select, TextArea, TextInput } from '@/components/ui'

export function SaleModal({
  open,
  onClose,
  sale,
  accounts,
}: {
  open: boolean
  onClose: () => void
  sale: Sale | null
  accounts: { id: string; name: string; bannedAt?: number }[]
}) {
  const [form, setForm] = useState<Sale | null>(sale)
  useEffect(() => setForm(sale), [sale])
  if (!form) return null

  const set = <K extends keyof Sale>(k: K, v: Sale[K]) => setForm({ ...form, [k]: v })

  const save = async () => {
    if (!form.productName.trim()) return toast.error('Podaj nazwę produktu.')
    if (!form.salePrice || form.salePrice <= 0) return toast.error('Podaj cenę sprzedaży.')
    await putEntity('sales', form)
    let restocked = false
    if (sale && shouldRestockOnSave(sale.status, form.status, !!form.productId)) {
      restocked = await restockOnRefund(form.productId!) // helper gwarantuje productId
    }
    onClose()
    toast.success(
      restocked ? 'Zwrot zapisany — przedmiot wrócił do magazynu 📦' : 'Zapisano sprzedaż.',
    )
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Wpis sprzedaży"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Anuluj</Button>
          <Button onClick={save}>Zapisz</Button>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Produkt" className="sm:col-span-2">
          <TextInput value={form.productName} onChange={(e) => set('productName', e.target.value)} autoFocus />
        </Field>
        <Field label="Konto">
          <Select value={form.accountId ?? ''} onChange={(e) => set('accountId', e.target.value || undefined)}>
            <option value="">— brak —</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{accountLabel(a)}</option>
            ))}
          </Select>
        </Field>
        <Field label={`Cena sprzedaży (${form.currency})`}>
          <NumberInput value={form.salePrice} onValueChange={(n) => set('salePrice', n ?? 0)} />
        </Field>
        <Field label="Koszt zakupu">
          <NumberInput value={form.purchaseCost} onValueChange={(n) => set('purchaseCost', n)} />
        </Field>
        <Field label="Data sprzedaży">
          <TextInput
            type="date"
            value={dateInputValue(form.soldAt)}
            onChange={(e) => set('soldAt', dateFromInput(e.target.value, form.soldAt))}
          />
        </Field>
        {/* Podpowiedź optymistyczna: sam restock i tak strzeże warunku 'sold'
            w restockOnRefund, więc dla ręcznie przeniesionego przedmiotu efekt
            może nie nastąpić mimo podpowiedzi (rzadki przypadek). */}
        <Field
          label="Status"
          hint={
            form.status === 'returned' && form.productId && sale?.status !== 'returned'
              ? 'Po zapisaniu przedmiot wróci do magazynu.'
              : undefined
          }
        >
          <Select value={form.status} onChange={(e) => set('status', e.target.value as SaleStatus)}>
            {Object.entries(SALE_STATUS_LABELS).map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </Select>
        </Field>
        {/* Rzadko używane — zwinięte, ale nagłówek pokazuje, co jest wypełnione. */}
        <MoreFields filled={saleExtras(form)} className="sm:col-span-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Marka">
              <TextInput value={form.brand ?? ''} onChange={(e) => set('brand', e.target.value)} />
            </Field>
            <Field label="Ilość">
              <NumberInput integer value={form.quantity} onValueChange={(n) => set('quantity', Math.max(1, n ?? 1))} />
            </Field>
            <Field label="Koszt wysyłki (Twój)">
              <NumberInput value={form.shippingCost} onValueChange={(n) => set('shippingCost', n)} />
            </Field>
            <Field label="Prowizja / opłaty">
              <NumberInput value={form.platformFee} onValueChange={(n) => set('platformFee', n)} />
            </Field>
            <Field label="Inne koszty">
              <NumberInput value={form.otherCosts} onValueChange={(n) => set('otherCosts', n)} />
            </Field>
            <Field label="Kupujący">
              <TextInput value={form.buyer ?? ''} onChange={(e) => set('buyer', e.target.value)} />
            </Field>
            <Field label="Notatki" className="sm:col-span-2">
              <TextArea rows={2} value={form.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
            </Field>
          </div>
        </MoreFields>
      </div>
    </Modal>
  )
}
