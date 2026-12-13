import HeaderBox from '@/components/HeaderBox'
import React from 'react'
import { getLoggedInUser } from '@/lib/actions/user.actions';
import { getAccounts, getAccount } from '@/lib/actions/bank.actions';
import { formatAmount } from '@/lib/utils';
import TransactionsTable from '@/components/TransactionsTable';
import OpenAccountButton from '@/components/OpenAccountButton';
import Link from 'next/link';

const TransactionHistory = async ({ searchParams }: SearchParamProps) => {
    const { id } = await searchParams;

    const loggedIn = await getLoggedInUser();

    //if no user logged in, render a friendly message
    if (!loggedIn) {
        return (
            <div className="transactions">
                <HeaderBox
                    title="Transaction History"
                    subtext="You must be logged in to view this page."
                />
                <p className="text-center mt-4">Please log in to continue.</p>
            </div>
        );
    }
    const accounts = await getAccounts({ userId: loggedIn.$id });

    if (!accounts) {
        return (
            <div className="transactions">
                <HeaderBox title="Transaction History" subtext="Your accounts could not be loaded. Please refresh the page." />
            </div>
        );
    }

    // "View all" and the account cards link here with ?id= to show one account.
    const accountsData: Account[] = accounts.data;
    const selected = accountsData.filter((acc) => acc.appwriteItemId === id);
    const shown = selected.length > 0 ? selected : accountsData;

    // Fetch full details for each account
    const allAccounts = await Promise.all(
        shown.map(async (acc: Account) => {
            const details = await getAccount({ appwriteItemId: acc.appwriteItemId });
            return details;
        })
    );

    return (
        <div className="transactions">
            <div className="transactions-header">
                <section className="flex w-full flex-wrap items-center justify-between gap-4">
                    <HeaderBox
                        title="Transaction History"
                        subtext={selected.length > 0 ? "Transactions for one account." : "See all your accounts and transactions."}
                    />
                    {accountsData.length > 0 && (
                        <a
                            href="/api/transactions-pdf"
                            className="px-4 py-2 bg-blue-600 text-white rounded-lg whitespace-nowrap"
                        >
                            Download PDF
                        </a>
                    )}
                </section>
                {selected.length > 0 && accountsData.length > 1 && (
                    <Link href="/transaction-history" className="view-all-btn w-fit">
                        Show all accounts
                    </Link>
                )}
            </div>

            {accountsData.length === 0 && (
                <div className="flex flex-col gap-4">
                    <p className="text-14 text-gray-600">You don&apos;t have an account yet, so there are no transactions.</p>
                    <div><OpenAccountButton kind="bank" primary /></div>
                </div>
            )}

            <div className="space-y-10">
                {allAccounts.filter(Boolean).map((account, index) => (
                    <div key={index} className="space-y-6">
                        {/* Blue Bold Separator */}
                        {index > 0 && (
                            <div className="w-full border-t-2 border-blue-600 my-6"></div>
                        )}

                        {/* ACCOUNT HEADER */}
                        <div className="transactions-account">
                            <div className="flex flex-col gap-2">
                                <h2 className="text-18 font-bold text-white">
                                    {account?.data.name}
                                </h2>
                                <p className="text-14 text-blue-25">
                                    {account?.data.officialName}
                                </p>
                                <p className="text-14 font-semibold tracking-[1.1px] text-white">
                                    ●●●● ●●●● ●●●● <span className="text-16">{account?.data.mask}</span>
                                </p>
                            </div>

                            <div className="transactions-account-balance">
                                <p className="text-14">Current Balance</p>
                                <p className="text-24 text-center font-bold">
                                    {formatAmount(account?.data.currentBalance)}
                                </p>
                            </div>
                        </div>

                        {/* FULL TRANSACTION TABLE */}
                        <TransactionsTable transactions={account?.transactions ?? []} />
                    </div>
                ))}
            </div>
        </div>
    );
};

export default TransactionHistory;
