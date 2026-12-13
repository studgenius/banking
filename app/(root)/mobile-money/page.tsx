import HeaderBox from '@/components/HeaderBox'
import MobileMoneyPanel from '@/components/MobileMoneyPanel'
import { getMobileMoneyOverview } from '@/lib/actions/rail.actions'

export const dynamic = 'force-dynamic'

const MobileMoney = async () => {
    const overview = await getMobileMoneyOverview();

    return (
        <section className="payment-transfer">
            <HeaderBox
                title="Mobile money"
                subtext="Add money from MTN MoMo or Orange Money, or send money to a mobile money wallet."
            />
            {overview ? (
                <MobileMoneyPanel overview={overview} />
            ) : (
                <p className="mt-4">Please sign in again.</p>
            )}
        </section>
    )
}

export default MobileMoney
