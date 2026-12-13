import HeaderBox from '@/components/HeaderBox'
import SecurityPanel from '@/components/SecurityPanel'
import { getSecurityOverview } from '@/lib/actions/security.actions'

const Security = async () => {
    const overview = await getSecurityOverview();

    return (
        <section className="payment-transfer">
            <HeaderBox
                title="Security"
                subtext="Two-step sign-in, the devices that use your account, and security alerts."
            />
            {overview ? (
                <SecurityPanel overview={overview} />
            ) : (
                <p className="mt-4">Please sign in again.</p>
            )}
        </section>
    )
}

export default Security
