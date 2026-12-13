import BankCard from '@/components/BankCard';
import HeaderBox from '@/components/HeaderBox'
import { getAccounts } from '@/lib/actions/bank.actions';
import { getLoggedInUser } from '@/lib/actions/user.actions';
import React from 'react'
import SandboxFundsButton from '@/components/SandboxFundsButton';
import AccountFreezeControl from '@/components/AccountFreezeControl';

const MyBanks = async () => {
    const loggedIn = await getLoggedInUser();
    if (!loggedIn) {
        return (
            <section className='flex'>
                <div className="my-banks">
                    <HeaderBox
                        title="My Bank Accounts"
                        subtext="Please log in to view your bank accounts."
                    />
                </div>
            </section>
        )
    }
    const sandbox = process.env.SANDBOX_MODE === "true";
    const accounts = await getAccounts({
        userId: loggedIn.$id
    })

    return (
        <section className='flex'>
            <div className="my-banks">
                <HeaderBox
                    title="My Bank Accounts"
                    subtext="Effortlessly manage your banking activities."
                />

                <div className="space-y-4">
                    <h2 className="header-2">
                        Your cards
                    </h2>
                    <div className="flex flex-wrap gap-6">
                        {accounts && accounts.data.map((a: Account) => (
                            <div key={a.id} className="flex flex-col gap-2">
                                <BankCard
                                    account={a}
                                    userName={loggedIn?.firstName}
                                />
                                <AccountFreezeControl accountId={a.id} frozen={a.status === "frozen"} />
                                {sandbox && <SandboxFundsButton accountId={a.id} />}
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </section>
    )
}

export default MyBanks