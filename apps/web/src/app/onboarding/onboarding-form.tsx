"use client";

import { Group, Radio, Text } from "@mantine/core";
import { Checkbox } from "@/components/ui";
import { useActionState, useState } from "react";
import { createFirstCompanyAction } from "@/server/actions/onboarding";
import type { ActionResult } from "@/server/actions/auth";
import { Alert, Button, Card, Input, Label, Select } from "@/components/ui";
import { t } from "@/lib/i18n";

export function OnboardingForm() {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(createFirstCompanyAction, null);
  const [orgType, setOrgType] = useState<"single" | "studio">("single");
  const d = t();
  return (
    <form action={action} className="space-y-6">
      <Card className="space-y-4">
        <div>
          <Label>{d.onboarding.orgType}</Label>
          {/* Radio.Card nuk ka input të formës: vlera dërgohet me fushën e fshehur. */}
          <input type="hidden" name="orgType" value={orgType} />
          <Radio.Group value={orgType} onChange={(v) => setOrgType(v === "studio" ? "studio" : "single")}>
            <div className="grid gap-2 sm:grid-cols-2">
              <Radio.Card value="single" radius="md" p="md">
                <Group wrap="nowrap" gap="sm">
                  <Radio.Indicator />
                  <Text size="sm">{d.onboarding.orgSingle}</Text>
                </Group>
              </Radio.Card>
              <Radio.Card value="studio" radius="md" p="md">
                <Group wrap="nowrap" gap="sm">
                  <Radio.Indicator />
                  <Text size="sm">{d.onboarding.orgStudio}</Text>
                </Group>
              </Radio.Card>
            </div>
          </Radio.Group>
        </div>
        <div>
          <Label htmlFor="orgName">{d.onboarding.orgName}</Label>
          <Input id="orgName" name="orgName" required minLength={2} />
        </div>
      </Card>

      <Card className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="nipt">{d.onboarding.nipt}</Label>
          <Input id="nipt" name="nipt" placeholder="K12345678A" required pattern="[A-Za-z][0-9]{8}[A-Za-z]" className="uppercase" />
        </div>
        <div>
          <Label htmlFor="legal_form">{d.onboarding.legalForm}</Label>
          <Select id="legal_form" name="legal_form" defaultValue="shpk">
            {Object.entries(d.legalForms).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </Select>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="legal_name">{d.onboarding.legalName}</Label>
          <Input id="legal_name" name="legal_name" required minLength={2} />
        </div>
        <div>
          <Label htmlFor="trade_name">{d.onboarding.tradeName}</Label>
          <Input id="trade_name" name="trade_name" />
        </div>
        <div>
          <Label htmlFor="administrator_name">{d.onboarding.administrator}</Label>
          <Input id="administrator_name" name="administrator_name" />
        </div>
        <div>
          <Label htmlFor="city">{d.onboarding.city}</Label>
          <Input id="city" name="city" />
        </div>
        <div>
          <Label htmlFor="address">{d.onboarding.address}</Label>
          <Input id="address" name="address" />
        </div>
        <div>
          <Label htmlFor="tax_regime">{d.onboarding.taxRegime}</Label>
          <Select id="tax_regime" name="tax_regime" defaultValue="standard">
            {Object.entries(d.taxRegimes).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="base_currency">{d.onboarding.currency}</Label>
          <Select id="base_currency" name="base_currency" defaultValue="ALL">
            <option value="ALL">LEK (ALL)</option>
            <option value="EUR">EUR</option>
            <option value="USD">USD</option>
          </Select>
        </div>
        <Checkbox className="sm:col-span-2" name="vat_registered" defaultChecked label={d.onboarding.vatRegistered} />
      </Card>

      {state && !state.ok && <Alert tone="danger">{state.error}</Alert>}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? d.common.loading : d.onboarding.submit}
      </Button>
    </form>
  );
}
