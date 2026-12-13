import HeaderBox from '@/components/HeaderBox'
import OpenAccountButton from '@/components/OpenAccountButton';
import RecentTransactions from '@/components/RecentTransactions';
import RightSidebar from '@/components/RightSidebar';
import TotalBalanceBox from '@/components/TotalBalanceBox';
import { getAccount, getAccounts } from '@/lib/actions/bank.actions';
import { getLoggedInUser } from '@/lib/actions/user.actions';

const Home = async ({ searchParams }: SearchParamProps) => {
    const { id, page } = await searchParams;

    const currentPage = Number(page as string) || 1;
    const loggedIn = await getLoggedInUser();
    if (!loggedIn) return null; // the layout already sends signed-out visitors to /sign-in

    const accounts = await getAccounts({ userId: loggedIn.$id })

    if (!accounts) {
        return (
            <section className="home">
                <div className="home-content">
                    <HeaderBox title="Home" subtext="Your accounts could not be loaded. Please refresh the page." />
                </div>
            </section>
        )
    }

    const accountsData: Account[] = accounts.data;

    if (accountsData.length === 0) {
        return (
            <section className="home">
                <div className="home-content">
                    <HeaderBox
                        type="greeting"
                        title="Welcome,"
                        user={loggedIn.firstName || 'Guest'}
                        subtext="You don't have an account yet. Open one in FCFA to receive and send money."
                    />
                    <div className="flex flex-wrap gap-4">
                        <OpenAccountButton kind="bank" primary />
                        <OpenAccountButton kind="savings" />
                    </div>
                </div>
            </section>
        )
    }

    // Only show an account the user owns; fall back to the first one.
    const appwriteItemId = accountsData.find((a) => a.appwriteItemId === id)?.appwriteItemId ?? accountsData[0].appwriteItemId;

    const account = await getAccount({ appwriteItemId })

    return (
        <section className="home">
            <div className="home-content">
                <header className="home-header">
                    <HeaderBox
                        type="greeting"
                        title="Welcome,"
                        user={loggedIn.firstName || 'Guest'}
                        subtext="Access and manage your account and transactions efficiently."
                    />

                    <TotalBalanceBox
                        accounts={accountsData}
                        totalBanks={accounts.totalBanks}
                        totalCurrentBalance={accounts.totalCurrentBalance}
                    />
                </header>

                <RecentTransactions
                    accounts={accountsData}
                    transactions={account?.transactions}
                    appwriteItemId={appwriteItemId}
                    page={currentPage}
                />
            </div>

            <RightSidebar
                user={loggedIn}
                transactions={account?.transactions ?? []}
                banks={accountsData.slice(0, 2)}
            />
        </section>
    )
}

export default Home
