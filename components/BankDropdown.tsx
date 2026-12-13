"use client";

import Image from "next/image";
import { useState } from "react";

import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectTrigger,
} from "@/components/ui/select";
import { formatAmount } from "@/lib/utils";

export const BankDropdown = ({
    accounts = [],
    setValue,
    otherStyles,
}: BankDropdownProps) => {
    const [selected, setSelected] = useState(accounts[0]);

    const handleBankChange = (id: string) => {
        const account = accounts.find((account) => account.appwriteItemId === id);
        if (!account) return;

        setSelected(account);
        if (setValue) {
            setValue("senderBank", id, { shouldValidate: true });
        }
    };

    if (!selected) return null;

    return (
        <Select
            defaultValue={selected.appwriteItemId}
            onValueChange={(value) => handleBankChange(value)}
        >
            <SelectTrigger
                className={`flex w-full bg-white gap-3 md:w-[300px] ${otherStyles}`}
            >
                <Image
                    src="/icons/credit-card.svg"
                    width={20}
                    height={20}
                    alt="account"
                />
                <p className="line-clamp-1 w-full text-left">{selected.name}</p>
            </SelectTrigger>
            <SelectContent
                className={`w-full bg-white md:w-[300px] ${otherStyles}`}
                align="end"
            >
                <SelectGroup>
                    <SelectLabel className="py-2 font-normal text-gray-500">
                        Select a bank to display
                    </SelectLabel>
                    {accounts.map((account: Account) => (
                        <SelectItem
                            key={account.id}
                            value={account.appwriteItemId}
                            className="cursor-pointer border-t"
                        >
                            <div className="flex flex-col ">
                                <p className="text-16 font-medium">{account.name}</p>
                                <p className="text-14 font-medium text-blue-600">
                                    {formatAmount(account.currentBalance)}
                                </p>
                            </div>
                        </SelectItem>
                    ))}
                </SelectGroup>
            </SelectContent>
        </Select>
    );
};