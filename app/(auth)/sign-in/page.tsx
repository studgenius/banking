import AuthForm from '@/components/AuthForm'
import DemoAccounts from '@/components/DemoAccounts'
import { DEMO_PASSWORD, DEMO_PERSONAS, demoAccountsEnabled, demoEmail } from '@/lib/server/demo'
import React from 'react'

// Read the demo settings at request time, not build time.
export const dynamic = 'force-dynamic'

const SignIn = () => {
    // Demo accounts appear only while they are turned on (ALLOW_DEMO_ACCOUNTS or a sandbox preview).
    const personas: DemoPersonaSummary[] = demoAccountsEnabled()
        ? DEMO_PERSONAS.map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`, email: demoEmail(p), city: p.city }))
        : [];

    return (
        <section className="flex-center size-full max-sm:px-6">
            <AuthForm type="sign-in">
                {personas.length > 0 && <DemoAccounts personas={personas} password={DEMO_PASSWORD} />}
            </AuthForm>
        </section>
    )
}

export default SignIn
