"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useForm } from "react-hook-form";
import * as z from "zod";

import { submitTransfer } from "@/lib/actions/transaction.actions";

import { BankDropdown } from "./BankDropdown";
import { Button } from "./ui/button";
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "./ui/form";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
//import { updateBankBalance } from "@/lib/actions/bank.actions";

// Zod schema
const formSchema = z.object({
    email: z.string().email("Invalid email address"),
    name: z.string().min(0, "Transfer note is too short"), // optional note
    amount: z.string().min(1, "Amount is required"),
    senderBank: z.string().min(1, "Please select a valid bank account"),
    sharableId: z.string().min(8, "Please select a valid sharable Id"),
});

type FormValues = z.infer<typeof formSchema>;

// Field definitions
const fields: {
    name: keyof FormValues;
    label: string;
    placeholder?: string;
    description?: string;
    type?: "input" | "textarea" | "bank";
}[] = [
        {
            name: "senderBank",
            label: "Select Source Bank",
            description: "Select the bank account you want to transfer funds from",
            type: "bank",
        },
        {
            name: "name",
            label: "Transfer Note (Optional)",
            placeholder: "Write a short note here",
            description: "Provide any additional information or instructions",
            type: "textarea",
        },
        {
            name: "email",
            label: "Recipient's Email Address",
            placeholder: "ex: johndoe@gmail.com",
            type: "input",
        },
        {
            name: "sharableId",
            label: "Receiver's Share ID",
            placeholder: "The share ID shown on the receiver's account",
            type: "input",
        },
        {
            name: "amount",
            label: "Amount (FCFA)",
            placeholder: "ex: 5000",
            type: "input",
        },
    ];

interface PaymentTransferFormProps {
    accounts: any[];
}

const PaymentTransferForm = ({ accounts }: PaymentTransferFormProps) => {
    const router = useRouter();
    const [isLoading, setIsLoading] = useState(false);
    // One key per transfer attempt, so a double click or retry never sends twice.
    const idempotencyKey = useRef<string>(crypto.randomUUID());

    const form = useForm<FormValues>({
        resolver: zodResolver(formSchema),
        defaultValues: {
            name: "",
            email: "",
            amount: "",
            // The dropdown shows the first account, so it is selected from the start.
            senderBank: accounts[0]?.appwriteItemId ?? "",
            sharableId: "",
        },
    });

    const submit = async (data: FormValues) => {
        setIsLoading(true);

        try {
            const result = await submitTransfer({
                idempotencyKey: idempotencyKey.current,
                senderBankId: data.senderBank,
                sharableId: data.sharableId,
                amount: data.amount,
                name: data.name,
                email: data.email,
            });

            if (!result.ok) {
                form.setError("root", { message: result.error });
                return;
            }

            idempotencyKey.current = crypto.randomUUID();
            form.reset();
            if (result.status === "held") {
                router.push("/security?held=1");
                return;
            }
            router.push("/");
        } catch (error) {
            console.error("Submitting create transfer request failed:", error);
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <Form {...form}>
            <form onSubmit={form.handleSubmit(submit)} className="flex flex-col">
                {fields.map((field) => (
                    <FormField
                        key={field.name}
                        control={form.control}
                        name={field.name}
                        render={({ field: controllerField }) => (
                            <FormItem className="border-t border-gray-200">
                                <div className="payment-transfer_form-item py-5">
                                    <FormLabel className="text-14 w-full max-w-[280px] font-medium text-gray-700">
                                        {field.label}
                                    </FormLabel>
                                    {field.description && (
                                        <FormDescription className="text-12 font-normal text-gray-600">
                                            {field.description}
                                        </FormDescription>
                                    )}
                                    <div className="flex w-full flex-col">
                                        <FormControl>
                                            {field.type === "textarea" ? (
                                                <Textarea
                                                    placeholder={field.placeholder}
                                                    className="input-class"
                                                    {...controllerField}
                                                />
                                            ) : field.type === "bank" ? (
                                                <BankDropdown
                                                    accounts={accounts}
                                                    setValue={form.setValue}
                                                    otherStyles="w-full!"
                                                />
                                            ) : (
                                                <Input
                                                    placeholder={field.placeholder}
                                                    className="input-class"
                                                    {...controllerField}
                                                />
                                            )}
                                        </FormControl>
                                        <FormMessage className="text-12 text-red-500" />
                                    </div>
                                </div>
                            </FormItem>
                        )}
                    />
                ))}

                {form.formState.errors.root?.message && (
                    <p role="alert" className="text-14 py-2 text-red-600">
                        {form.formState.errors.root.message}
                    </p>
                )}

                <div className="payment-transfer_btn-box">
                    <Button type="submit" className="payment-transfer_btn">
                        {isLoading ? (
                            <>
                                <Loader2 size={20} className="animate-spin" /> &nbsp; Sending...
                            </>
                        ) : (
                            "Transfer Funds"
                        )}
                    </Button>
                </div>
            </form>
        </Form>
    );
};

export default PaymentTransferForm;